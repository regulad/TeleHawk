using System.IO;
using System.Net;
using System.Security.Cryptography;
using System.Threading.Tasks;
using Vortice.MediaFoundation;

namespace TeleHawk.Server;

/// <summary>
/// Serves the web client and its WebSocket on the loopback addresses only. Reaching it from another
/// device takes a proxy on this machine, such as <c>tailscale serve</c>.
/// </summary>
/// <remarks>
/// <see cref="HttpListener"/> with IP-literal prefixes, because it needs no elevation there and
/// accepts whatever Host header a proxy passes on, which a <c>localhost</c> prefix rejects. IPv4 and
/// IPv6 take a listener each: one listener can't hold both literals on one port.
/// </remarks>
/// <param name="port">The loopback port to listen on.</param>
/// <param name="assets">The web client's files by name, or null for a name it doesn't have.</param>
public sealed class StreamServer(int port, Func<string, byte[]?> assets) : IDisposable
{
    private static readonly TimeSpan ShutdownTimeout = TimeSpan.FromSeconds(1);

    private readonly List<HttpListener> _listeners = [];
    private readonly InputLatch _input = new();
    private readonly object _gate = new();
    private volatile ClientSession? _client;
    private volatile PlaybackSpeed _speed;
    private bool _started;
    private IReadOnlyList<VideoCodec> _offer = [];

    public int Port { get; } = port;

    public ServerStats Stats { get; } = new();

    public bool HasClient => _client is not null;

    /// <summary>How the client wants the game to run. Play when there is none.</summary>
    public PlaybackSpeed Speed => _speed;

    /// <exception cref="HttpListenerException">The port is taken.</exception>
    public void Start()
    {
        // Media Foundation, for the encoders. Its calls are counted, so Dispose undoes only its own.
        MediaFactory.MFStartup(true).CheckError();
        _started = true;
        _offer = VideoCodec.Available();

        // IPv6 first. A machine with IPv6 turned off still gets the IPv4 listener.
        try
        {
            Listen("[::1]");
        }
        catch (HttpListenerException) when (!System.Net.Sockets.Socket.OSSupportsIPv6)
        {
        }

        Listen("127.0.0.1");
    }

    /// <summary>The input for the next frame.</summary>
    public InputState TakeInput() => _input.Take();

    public void PublishFrame(int[] pixels, int width, int height, DsScreenSettings screens) =>
        _client?.OfferFrame(pixels, width, height, screens);

    /// <param name="samples">Interleaved stereo samples.</param>
    /// <param name="count">The number of samples per channel.</param>
    public void PublishAudio(short[] samples, int count)
    {
        // Rewinding makes a blip of sound with each step back, which is only noise.
        if (_speed != PlaybackSpeed.Rewind)
        {
            _client?.OfferAudio(samples, count);
        }
    }

    public void Dispose()
    {
        // The client's socket goes first, while its listener still runs: cancelling its I/O after the
        // listener has closed never returns. The wait is bounded, so that closing the tool's window
        // can't hang BizHawk.
        if (_client is { } client)
        {
            client.Abort();
            client.Completion.Wait(ShutdownTimeout);
        }

        foreach (var listener in _listeners)
        {
            listener.Close();
        }

        _listeners.Clear();
        _client = null;
        _input.Release();
        _speed = PlaybackSpeed.Play;
        if (_started)
        {
            _started = false;
            MediaFactory.MFShutdown();
        }
    }

    private void Listen(string address)
    {
        var listener = new HttpListener();
        listener.Prefixes.Add($"http://{address}:{Port}/");
        try
        {
            listener.Start();
        }
        catch
        {
            listener.Close();
            throw;
        }

        _listeners.Add(listener);
        _ = Task.Run(() => AcceptAsync(listener));
    }

    private async Task AcceptAsync(HttpListener listener)
    {
        while (listener.IsListening)
        {
            HttpListenerContext context;
            try
            {
                context = await listener.GetContextAsync().ConfigureAwait(false);
            }
            catch (Exception e) when (e is HttpListenerException or ObjectDisposedException or InvalidOperationException)
            {
                return;
            }

            _ = Task.Run(() => HandleAsync(context));
        }
    }

    private async Task HandleAsync(HttpListenerContext context)
    {
        try
        {
            var request = context.Request;
            if (!AccessRules.HostAllowed(request.UserHostName))
            {
                Answer(context.Response, HttpStatusCode.Forbidden);
            }
            else if (!request.IsWebSocketRequest)
            {
                ServeAsset(context);
            }
            else if (!AccessRules.OriginAllowed(request.Headers["Origin"], request.UserHostName))
            {
                Answer(context.Response, HttpStatusCode.Forbidden);
            }
            else
            {
                var accepted = await context.AcceptWebSocketAsync(null).ConfigureAwait(false);
                await ServeClientAsync(new ClientSession(accepted.WebSocket, _offer, Stats, OnInput, OnSpeed)).ConfigureAwait(false);
            }
        }
        catch (Exception e) when (e is HttpListenerException or ObjectDisposedException or IOException)
        {
            // The requester hung up.
        }
    }

    private async Task ServeClientAsync(ClientSession session)
    {
        lock (_gate)
        {
            _client?.Replace();
            _input.Release();
            _speed = PlaybackSpeed.Play;
            _client = session;
        }

        try
        {
            await session.RunAsync().ConfigureAwait(false);
        }
        finally
        {
            lock (_gate)
            {
                if (_client == session)
                {
                    _client = null;
                    _input.Release();
                    _speed = PlaybackSpeed.Play;
                }
            }
        }
    }

    private void OnInput(ClientSession from, InputState state)
    {
        lock (_gate)
        {
            if (_client == from)
            {
                _input.Update(state);
            }
        }
    }

    private void OnSpeed(ClientSession from, PlaybackSpeed speed)
    {
        lock (_gate)
        {
            if (_client == from)
            {
                _speed = speed;
            }
        }
    }

    private void ServeAsset(HttpListenerContext context)
    {
        var response = context.Response;
        var path = context.Request.Url.AbsolutePath;
        var name = path == "/" ? "index.html" : path.Substring(1);
        if (context.Request.HttpMethod != "GET" || name.IndexOfAny(['/', '\\']) >= 0 || assets(name) is not { } body)
        {
            Answer(response, HttpStatusCode.NotFound);
            return;
        }

        // A browser keeps the file but asks each time whether it changed, so that a new DLL's page is
        // used at once while an unchanged skin and pdf.js aren't sent again.
        var tag = EntityTag(body);
        response.ContentType = ContentTypeOf(name);
        response.Headers["Cache-Control"] = "no-cache";
        response.Headers["ETag"] = tag;
        response.Headers["X-Content-Type-Options"] = "nosniff";
        response.Headers["Referrer-Policy"] = "no-referrer";
        // Inline styles are allowed for the haptics polyfill, which places its switches with them.
        response.Headers["Content-Security-Policy"] =
            "default-src 'self'; style-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
        if (context.Request.Headers["If-None-Match"] == tag)
        {
            Answer(response, HttpStatusCode.NotModified);
            return;
        }

        response.ContentLength64 = body.Length;
        response.OutputStream.Write(body, 0, body.Length);
        response.Close();
    }

    private static string EntityTag(byte[] body)
    {
        using var sha256 = SHA256.Create();
        return "\"" + Convert.ToBase64String(sha256.ComputeHash(body)) + "\"";
    }

    /// <summary>Answers with a status and no body.</summary>
    private static void Answer(HttpListenerResponse response, HttpStatusCode status)
    {
        response.StatusCode = (int)status;
        response.Close();
    }

    private static string ContentTypeOf(string name) => Path.GetExtension(name) switch
    {
        ".html" => "text/html; charset=utf-8",
        ".js" => "text/javascript; charset=utf-8",
        ".css" => "text/css; charset=utf-8",
        ".webmanifest" => "application/manifest+json",
        ".woff2" => "font/woff2",
        ".txt" => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    };
}
