using System.Collections.Concurrent;
using System.Runtime.InteropServices;
using System.Threading;
using Vortice.MediaFoundation;

namespace TeleHawk.Server;

/// <summary>One encoded frame: an H.264 access unit (Annex B) or an AV1 temporal unit.</summary>
internal sealed record EncodedFrame(byte[] Data, bool KeyFrame);

/// <summary>
/// A Media Foundation encoder transform, through the Vortice binding that BizHawk ships, at low
/// latency. Software transforms are driven directly; hardware ones are asynchronous, and say through
/// events when they want input and when they have output.
/// </summary>
internal sealed class VideoEncoder : IDisposable
{
    // The DS runs at 59.8 frames a second. The encoder only uses this to budget bits per frame.
    private const int FramesPerSecond = 60;
    private const long FrameDuration = 10_000_000 / FramesPerSecond;

    // How long a hardware encoder may take over one frame. Its first one includes setting up the GPU.
    private static readonly TimeSpan OutputTimeout = TimeSpan.FromMilliseconds(500);

    // From mfobjects.h.
    private const uint ProgressiveFrames = 2;
    private const uint Bt709Matrix = 1;
    private const uint Bt709Primaries = 2;
    private const uint Bt709Transfer = 5;
    private const uint LimitedRange = 2;
    private static readonly Guid YuvMatrix = new("3e23d450-2c75-4d25-a00e-b91670d12327");
    private static readonly Guid VideoPrimaries = new("dbfbe4d7-0740-4ee0-8192-850ab0e21935");
    private static readonly Guid TransferFunction = new("5fb0fce9-be5c-4935-a811-ec838f8eed93");
    private static readonly Guid NominalRange = new("c21b8ee5-b956-4071-8daf-325edf5cab11");

    private readonly IMFTransform _transform;
    private readonly IMFMediaEventGenerator? _generator;
    private readonly BlockingCollection<MediaEventTypes> _events = new();
    private readonly int _width;
    private readonly int _height;
    private readonly byte[] _nv12;
    private readonly bool _providesSamples;
    private readonly Thread? _pump;
    private int _inputsWanted;
    private long _time;

    /// <param name="codec">One the PC can encode.</param>
    /// <param name="width">Even.</param>
    /// <param name="height">Even.</param>
    public VideoEncoder(VideoCodec codec, int width, int height)
    {
        _width = width;
        _height = height;
        _nv12 = new byte[width * height * 3 / 2];
        _transform = codec.CreateTransform()
            ?? throw new InvalidOperationException($"This PC has no {codec.Name} encoder.");
        try
        {
            var asynchronous = _transform.Attributes.GetUInt32(TransformAttributeKeys.TransformAsync, out var value).Success && value != 0;
            if (asynchronous)
            {
                _transform.Attributes.Set(TransformAttributeKeys.TransformAsyncUnlock, 1u);
            }

            _transform.Attributes.Set(SinkWriterAttributeKeys.LowLatency, 1u);
            // An encoder takes its output type first: the input types it offers depend on it.
            using (var output = VideoType(codec.Format))
            {
                output.Set(MediaTypeAttributeKeys.AvgBitrate, codec.BitsPerSecond);
                if (codec.Profile is { } profile)
                {
                    output.Set(MediaTypeAttributeKeys.Mpeg2Profile, profile);
                }

                _transform.SetOutputType(0, output, 0);
            }

            using (var input = VideoType(VideoFormatGuids.NV12))
            {
                _transform.SetInputType(0, input, 0);
            }

            _providesSamples = ((OutputStreamInfoFlags)_transform.GetOutputStreamInfo(0).Flags
                & OutputStreamInfoFlags.OutputStreamProvidesSamples) != 0;
            if (asynchronous)
            {
                _generator = _transform.QueryInterface<IMFMediaEventGenerator>();
                _pump = new Thread(PumpEvents) { IsBackground = true, Name = "TeleHawk encoder events" };
                _pump.Start();
            }

            _transform.ProcessMessage(TMessageType.MessageNotifyBeginStreaming, default);
            _transform.ProcessMessage(TMessageType.MessageNotifyStartOfStream, default);
        }
        catch
        {
            Dispose();
            throw;
        }
    }

    /// <summary>
    /// The limited-range BT.709 that <see cref="ConvertToNv12"/> produces, as WebCodecs names it. The
    /// stream says the same, and a decoder that reads neither assumes it too.
    /// </summary>
    public static object ColorSpace { get; } =
        new { primaries = "bt709", transfer = "bt709", matrix = "bt709", fullRange = false };

    /// <param name="pixels">0xAARRGGBB, row by row, at the encoder's size.</param>
    /// <returns>The frames ready so far: usually this picture's, and none while one is held back.</returns>
    public IReadOnlyList<EncodedFrame> Encode(int[] pixels)
    {
        ConvertToNv12(pixels);
        var frames = new List<EncodedFrame>();
        if (_generator is not null)
        {
            while (_inputsWanted == 0 && TakeEvent(frames))
            {
            }

            if (_inputsWanted == 0)
            {
                return frames;
            }

            _inputsWanted--;
        }

        using (var sample = MediaFactory.MFCreateSample())
        using (var buffer = MediaFactory.MFCreateMemoryBuffer(_nv12.Length))
        {
            buffer.Lock(out var address, out _, out _);
            Marshal.Copy(_nv12, 0, address, _nv12.Length);
            buffer.Unlock();
            buffer.CurrentLength = _nv12.Length;
            sample.AddBuffer(buffer);
            sample.SampleTime = _time;
            sample.SampleDuration = FrameDuration;
            _transform.ProcessInput(0, sample, 0);
        }

        _time += FrameDuration;
        if (_generator is null)
        {
            while (ProcessOutput(frames))
            {
            }
        }
        else
        {
            var before = frames.Count;
            while (frames.Count == before && TakeEvent(frames))
            {
            }
        }

        return frames;
    }

    public void Dispose()
    {
        // Shutting an asynchronous transform down ends the event pump's wait. Nothing is released
        // while the pump may still be inside the transform.
        if (_pump is not null)
        {
            using var shutdown = _transform.QueryInterfaceOrNull<IMFShutdown>();
            shutdown?.Shutdown();
            if (!_pump.Join(OutputTimeout))
            {
                return;
            }
        }

        _generator?.Dispose();
        _transform.Dispose();
    }

    private void PumpEvents()
    {
        try
        {
            while (true)
            {
                using var next = _generator!.GetEvent(0);
                _events.Add(next.Type);
            }
        }
        catch (SharpGen.Runtime.SharpGenException)
        {
            // The transform was shut down.
            _events.CompleteAdding();
        }
    }

    // Handles the transform's next event, and says whether there was one in time.
    private bool TakeEvent(List<EncodedFrame> frames)
    {
        if (!_events.TryTake(out var next, OutputTimeout))
        {
            return false;
        }

        if (next == MediaEventTypes.TransformNeedInput)
        {
            _inputsWanted++;
        }
        else if (next == MediaEventTypes.TransformHaveOutput)
        {
            ProcessOutput(frames);
        }

        return true;
    }

    // Takes one frame from the transform, and says whether it had one.
    private bool ProcessOutput(List<EncodedFrame> frames)
    {
        using var sample = _providesSamples ? null : MediaFactory.MFCreateSample();
        using var buffer = _providesSamples
            ? null
            : MediaFactory.MFCreateMemoryBuffer(Math.Max(_transform.GetOutputStreamInfo(0).Size, _nv12.Length));
        sample?.AddBuffer(buffer!);

        // A sample of ours comes back as the same object, without a reference of its own, so only
        // ours is disposed. One the transform provides is ours to dispose.
        var output = new OutputDataBuffer { StreamID = 0, Sample = sample! };
        var result = _transform.ProcessOutput(ProcessOutputFlags.None, 1, ref output, out _);
        output.Events?.Dispose();
        using var provided = _providesSamples ? output.Sample : null;
        if (result.Code == ResultCode.TransformNeedMoreInput.Code)
        {
            return false;
        }

        if (result.Code == ResultCode.TransformStreamChange.Code)
        {
            using var type = _transform.GetOutputAvailableType(0, 0);
            _transform.SetOutputType(0, type, 0);
            return true;
        }

        result.CheckError();
        var encoded = (provided ?? sample)!;
        using var contiguous = encoded.ConvertToContiguousBuffer();
        contiguous.Lock(out var address, out _, out var length);
        var data = new byte[length];
        Marshal.Copy(address, data, 0, length);
        contiguous.Unlock();
        var keyFrame = encoded.GetUInt32(SampleAttributeKeys.CleanPoint, out var clean).Success && clean != 0;
        frames.Add(new EncodedFrame(data, keyFrame));
        return true;
    }

    private IMFMediaType VideoType(Guid format)
    {
        var type = MediaFactory.MFCreateMediaType();
        type.Set(MediaTypeAttributeKeys.MajorType, MediaTypeGuids.Video);
        type.Set(MediaTypeAttributeKeys.Subtype, format);
        type.Set(MediaTypeAttributeKeys.FrameSize, ((ulong)_width << 32) | (uint)_height);
        type.Set(MediaTypeAttributeKeys.FrameRate, ((ulong)FramesPerSecond << 32) | 1);
        type.Set(MediaTypeAttributeKeys.InterlaceMode, ProgressiveFrames);
        type.Set(MediaTypeAttributeKeys.PixelAspectRatio, (1UL << 32) | 1);
        type.Set(YuvMatrix, Bt709Matrix);
        type.Set(VideoPrimaries, Bt709Primaries);
        type.Set(TransferFunction, Bt709Transfer);
        type.Set(NominalRange, LimitedRange);
        return type;
    }

    // BT.709, limited range, with each chroma sample the mean of its 2x2 block. The integer weights are
    // ITU-R BT.709's, scaled by 256.
    private void ConvertToNv12(int[] pixels)
    {
        var chroma = _width * _height;
        for (var y = 0; y < _height; y += 2)
        {
            for (var x = 0; x < _width; x += 2)
            {
                var red = 0;
                var green = 0;
                var blue = 0;
                for (var i = 0; i < 4; i++)
                {
                    var at = ((y + (i >> 1)) * _width) + x + (i & 1);
                    var pixel = pixels[at];
                    var r = (pixel >> 16) & 0xFF;
                    var g = (pixel >> 8) & 0xFF;
                    var b = pixel & 0xFF;
                    _nv12[at] = (byte)((((47 * r) + (157 * g) + (16 * b) + 128) >> 8) + 16);
                    red += r;
                    green += g;
                    blue += b;
                }

                red = (red + 2) / 4;
                green = (green + 2) / 4;
                blue = (blue + 2) / 4;
                _nv12[chroma++] = (byte)((((-26 * red) - (86 * green) + (112 * blue) + 128) >> 8) + 128);
                _nv12[chroma++] = (byte)((((112 * red) - (102 * green) - (10 * blue) + 128) >> 8) + 128);
            }
        }
    }
}
