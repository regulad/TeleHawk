using System.Diagnostics;
using System.Net.WebSockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;

namespace TeleHawk.Server;

/// <summary>
/// One connected client, with an encoder of its own. The emulator thread only copies into it;
/// encoding and sending happen on this session's own task, so a slow client can never stall
/// emulation. Video is latest-wins: a frame the client couldn't take in time is replaced by the next
/// one, before it is encoded, since each encoded frame builds on the one before.
/// </summary>
internal sealed class ClientSession(
    WebSocket socket,
    IReadOnlyList<VideoCodec> offer,
    ServerStats stats,
    Action<ClientSession, InputState> onInput,
    Action<ClientSession, PlaybackSpeed> onSpeed)
{
    // A quarter of a second of audio. Past that the client is behind, and old sound is dropped.
    private const int MaxQueuedAudioBytes = Protocol.SampleRate * Protocol.Channels * sizeof(short) / 4;

    // Fast-forward makes sound faster than it plays. The client gets no more than real time's worth, so
    // that it neither falls behind nor takes several times the bandwidth. The margin is what the
    // emulator's clock may run ahead of this one; the burst, how much may arrive at once.
    private const double AudioSamplesPerSecond = Protocol.SampleRate * 1.01;
    private const double AudioBurstSamples = Protocol.SampleRate / 4;

    private static readonly TimeSpan CloseTimeout = TimeSpan.FromSeconds(2);

    private readonly CancellationTokenSource _cancel = new();
    private readonly TaskCompletionSource<bool> _completion = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly SemaphoreSlim _wake = new(0);
    private readonly object _gate = new();
    private readonly Queue<byte[]> _audio = new();
    private int _audioBytes;
    private readonly Stopwatch _audioClock = Stopwatch.StartNew();
    private double _audioAllowance = AudioBurstSamples;
    private double _audioSeconds;
    private int[] _pending = [];
    private int[] _working = [];
    private int _width;
    private int _height;
    private DsScreenSettings _screens;
    private bool _hasFrame;
    private volatile bool _replaced;
    // From the client's answer. No picture is encoded before it arrives.
    private volatile VideoCodec? _codec;

    /// <summary>Completes when the session is over and its socket is disposed.</summary>
    public Task Completion => _completion.Task;

    public void OfferFrame(int[] pixels, int width, int height, DsScreenSettings screens)
    {
        var count = width * height;
        lock (_gate)
        {
            if (_pending.Length != count)
            {
                _pending = new int[count];
            }

            Array.Copy(pixels, _pending, count);
            _width = width;
            _height = height;
            _screens = screens;
            _hasFrame = true;
        }

        _wake.Release();
    }

    /// <param name="samples">Interleaved stereo samples.</param>
    /// <param name="count">The number of samples per channel.</param>
    public void OfferAudio(short[] samples, int count)
    {
        if (count <= 0)
        {
            return;
        }

        var payload = count * Protocol.Channels * sizeof(short);
        var message = new byte[Protocol.HeaderLength + payload];
        message[0] = Protocol.AudioKind;
        Buffer.BlockCopy(samples, 0, message, Protocol.HeaderLength, payload);

        lock (_gate)
        {
            var now = _audioClock.Elapsed.TotalSeconds;
            _audioAllowance = Math.Min(AudioBurstSamples, _audioAllowance + ((now - _audioSeconds) * AudioSamplesPerSecond));
            _audioSeconds = now;
            if (_audioAllowance <= 0)
            {
                return;
            }

            _audioAllowance -= count;
            _audio.Enqueue(message);
            _audioBytes += message.Length;
            while (_audioBytes > MaxQueuedAudioBytes && _audio.Count > 1)
            {
                _audioBytes -= _audio.Dequeue().Length;
            }
        }

        _wake.Release();
    }

    /// <summary>Closes this session because a newer client took over.</summary>
    public void Replace()
    {
        _replaced = true;
        _wake.Release();
        _cancel.CancelAfter(CloseTimeout);
    }

    /// <summary>Ends the session without blocking the caller.</summary>
    /// <remarks>
    /// <see cref="CancellationTokenSource.Cancel()"/> runs its callbacks, which abort the socket, on the
    /// thread that calls it, so it gets a thread of its own.
    /// </remarks>
    public void Abort() => _ = Task.Run(_cancel.Cancel);

    public async Task RunAsync()
    {
        try
        {
            await SendTextAsync(Protocol.Hello(offer)).ConfigureAwait(false);
            var sending = Task.Run(SendLoopAsync);
            try
            {
                await ReceiveLoopAsync().ConfigureAwait(false);
            }
            finally
            {
                _cancel.Cancel();
                await sending.ConfigureAwait(false);
            }
        }
        catch (Exception e) when (IsDisconnect(e))
        {
            // The client went away, which is how a session normally ends.
        }
        finally
        {
            socket.Dispose();
            _completion.TrySetResult(true);
        }
    }

    private static bool IsDisconnect(Exception e) =>
        e is WebSocketException or OperationCanceledException or ObjectDisposedException or System.Net.HttpListenerException;

    private async Task ReceiveLoopAsync()
    {
        // Longer than any message a client sends.
        var buffer = new byte[1024];
        while (socket.State is WebSocketState.Open or WebSocketState.CloseSent)
        {
            var result = await socket.ReceiveAsync(new ArraySegment<byte>(buffer), _cancel.Token).ConfigureAwait(false);
            if (result.MessageType == WebSocketMessageType.Close || !result.EndOfMessage)
            {
                return;
            }

            if (result.MessageType == WebSocketMessageType.Binary && Protocol.TryParseInput(buffer, result.Count, out var state))
            {
                onInput(this, state);
            }
            else if (result.MessageType == WebSocketMessageType.Text)
            {
                var text = Encoding.UTF8.GetString(buffer, 0, result.Count);
                if (_codec is null && Protocol.ChooseCodec(text, offer) is { } codec)
                {
                    _codec = codec;
                    _wake.Release();
                }
                else if (Protocol.ParseSpeed(text) is { } speed)
                {
                    onSpeed(this, speed);
                }
            }
        }
    }

    private async Task SendLoopAsync()
    {
        VideoEncoder? encoder = null;
        ComposedPicture? encoded = null;
        int[]? spare = null;
        var announced = false;
        var clock = new Stopwatch();
        try
        {
            while (true)
            {
                await _wake.WaitAsync(_cancel.Token).ConfigureAwait(false);
                if (_replaced)
                {
                    await socket.CloseOutputAsync((WebSocketCloseStatus)Protocol.ReplacedCloseCode, "replaced", _cancel.Token)
                        .ConfigureAwait(false);
                    return;
                }

                while (TakeAudio() is { } chunk)
                {
                    await SendBinaryAsync(chunk).ConfigureAwait(false);
                }

                if (_codec is not { } codec || !TakeFrame(out var width, out var height, out var settings))
                {
                    continue;
                }

                clock.Restart();
                var screens = DsScreens.Locate(settings, width, height);
                var picture = ComposedPicture.From(_working, width, height, screens, spare);
                if (encoded is not null && picture.SamePixels(encoded))
                {
                    spare = picture.Pixels;
                    stats.CountUnchanged();
                    continue;
                }

                if (encoder is null || !picture.SameShape(encoded!))
                {
                    encoder?.Dispose();
                    encoder = new VideoEncoder(codec, picture.Width, picture.Height);
                    announced = false;
                    stats.Describe(width, height, picture, codec, screens is null);
                }

                var frames = encoder.Encode(picture.Pixels);
                spare = encoded?.Pixels;
                encoded = picture;
                foreach (var frame in frames)
                {
                    stats.CountFrame(frame.Data.Length, clock.Elapsed);
                    if (!announced)
                    {
                        await SendTextAsync(Protocol.Video(codec, picture)).ConfigureAwait(false);
                        announced = true;
                    }

                    await SendVideoAsync(frame).ConfigureAwait(false);
                }
            }
        }
        catch (Exception e)
        {
            // Cancelling ends the receive loop, which ends the session. Anything but the client leaving
            // is shown in the tool's window.
            if (!IsDisconnect(e))
            {
                stats.Fail(e.Message);
            }

            _cancel.Cancel();
        }
        finally
        {
            encoder?.Dispose();
        }
    }

    private byte[]? TakeAudio()
    {
        lock (_gate)
        {
            if (_audio.Count == 0)
            {
                return null;
            }

            var chunk = _audio.Dequeue();
            _audioBytes -= chunk.Length;
            return chunk;
        }
    }

    private bool TakeFrame(out int width, out int height, out DsScreenSettings screens)
    {
        lock (_gate)
        {
            width = _width;
            height = _height;
            screens = _screens;
            if (!_hasFrame)
            {
                return false;
            }

            (_pending, _working) = (_working, _pending);
            _hasFrame = false;
            return true;
        }
    }

    private Task SendVideoAsync(EncodedFrame frame)
    {
        var message = new byte[Protocol.HeaderLength + frame.Data.Length];
        message[0] = Protocol.VideoKind;
        message[1] = frame.KeyFrame ? Protocol.KeyFrameFlag : (byte)0;
        Buffer.BlockCopy(frame.Data, 0, message, Protocol.HeaderLength, frame.Data.Length);
        return SendBinaryAsync(message);
    }

    private Task SendBinaryAsync(byte[] message) =>
        socket.SendAsync(new ArraySegment<byte>(message), WebSocketMessageType.Binary, true, _cancel.Token);

    private Task SendTextAsync(string message) =>
        socket.SendAsync(new ArraySegment<byte>(Encoding.UTF8.GetBytes(message)), WebSocketMessageType.Text, true, _cancel.Token);
}
