using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Microsoft.VisualStudio.TestTools.UnitTesting;
using TeleHawk.Server;

namespace TeleHawk.Tests;

/// <summary>The server over real loopback sockets.</summary>
[TestClass]
public sealed class StreamServerTests
{
    private readonly CancellationTokenSource _timeout = new(TimeSpan.FromSeconds(10));
    private StreamServer _server = null!;
    private int _port;

    [TestInitialize]
    public void Start()
    {
        var probe = new TcpListener(IPAddress.Loopback, 0);
        probe.Start();
        _port = ((IPEndPoint)probe.LocalEndpoint).Port;
        probe.Stop();

        _server = new StreamServer(_port, name => name == "index.html" ? Encoding.UTF8.GetBytes("page") : null);
        _server.Start();
    }

    [TestCleanup]
    public void Stop() => _server.Dispose();

    [TestMethod]
    [DataRow("127.0.0.1")]
    [DataRow("[::1]")]
    public async Task ServesThePageOnBothLoopbackAddresses(string address)
    {
        var request = (HttpWebRequest)WebRequest.Create($"http://{address}:{_port}/");
        using var response = (HttpWebResponse)await request.GetResponseAsync();
        using var reader = new StreamReader(response.GetResponseStream());

        Assert.AreEqual("page", await reader.ReadToEndAsync());
        Assert.AreEqual("text/html; charset=utf-8", response.ContentType);
    }

    [TestMethod]
    public async Task SendsAFileAgainOnlyWhenItChanged()
    {
        using var http = new HttpClient();
        var url = $"http://127.0.0.1:{_port}/";

        using var first = await http.GetAsync(url);
        var tag = first.Headers.ETag;
        Assert.IsNotNull(tag);

        using var again = new HttpRequestMessage(HttpMethod.Get, url);
        again.Headers.IfNoneMatch.Add(tag);
        using var unchanged = await http.SendAsync(again);
        Assert.AreEqual(HttpStatusCode.NotModified, unchanged.StatusCode);
        Assert.AreEqual(0, (await unchanged.Content.ReadAsByteArrayAsync()).Length);

        using var stale = new HttpRequestMessage(HttpMethod.Get, url);
        stale.Headers.IfNoneMatch.Add(new EntityTagHeaderValue("\"other\""));
        using var changed = await http.SendAsync(stale);
        Assert.AreEqual("page", await changed.Content.ReadAsStringAsync());
    }

    [TestMethod]
    public async Task RefusesAHostNameItDoesNotKnow()
    {
        var request = (HttpWebRequest)WebRequest.Create($"http://127.0.0.1:{_port}/");
        request.Host = "rebound.example";

        var failure = await Assert.ThrowsExactlyAsync<WebException>(() => request.GetResponseAsync());

        Assert.AreEqual(HttpStatusCode.Forbidden, ((HttpWebResponse)failure.Response).StatusCode);
    }

    [TestMethod]
    public async Task RefusesAWebSocketFromAnotherOrigin()
    {
        using var socket = new ClientWebSocket();
        socket.Options.SetRequestHeader("Origin", "https://attacker.example");

        await Assert.ThrowsExactlyAsync<WebSocketException>(
            () => socket.ConnectAsync(new Uri($"ws://127.0.0.1:{_port}/"), _timeout.Token));
    }

    [TestMethod]
    public async Task SendsHelloThenH264AndSound()
    {
        using var socket = await ConnectAsync();
        var hello = Encoding.UTF8.GetString((await ReceiveAsync(socket)).Data);
        StringAssert.Contains(hello, "\"type\":\"hello\"");
        StringAssert.Contains(hello, "\"id\":\"h264\",\"codec\":\"avc1.640033\"");

        await AnswerAsync(socket, "h264");
        Publish(new int[256 * 384]);
        var video = Encoding.UTF8.GetString((await ReceiveAsync(socket)).Data);
        StringAssert.Contains(video, "\"type\":\"video\",\"id\":\"h264\"");
        StringAssert.Contains(video, "\"width\":512,\"height\":768");
        StringAssert.Contains(video, "\"bottom\":[0,384,512,384]");

        // The very first picture comes straight out, as a keyframe with its parameter sets.
        var first = (await ReceiveAsync(socket)).Data;
        Assert.AreEqual(Protocol.VideoKind, first[0]);
        Assert.AreEqual(Protocol.KeyFrameFlag, first[1]);
        var units = NalUnitTypes(first.Skip(Protocol.HeaderLength).ToArray()).ToList();
        CollectionAssert.Contains(units, 7, "a sequence parameter set");
        CollectionAssert.Contains(units, 5, "an IDR picture");

        _server.PublishAudio([1, -1], 1);
        var audio = (await ReceiveAsync(socket)).Data;
        CollectionAssert.AreEqual(new byte[] { Protocol.AudioKind, 0, 1, 0, 0xFF, 0xFF }, audio);
    }

    // Needs a GPU with an AV1 encoder, which GitHub's runners lack.
    [TestMethod]
    public async Task EncodesAv1OnTheGpuWhereThereIsOne()
    {
        using var socket = await ConnectAsync();
        var hello = Encoding.UTF8.GetString((await ReceiveAsync(socket)).Data);
        if (!hello.Contains("\"id\":\"av1\""))
        {
            Assert.Inconclusive("This PC has no AV1 encoder.");
        }

        await AnswerAsync(socket, "av1", "h264");
        var frame = new int[256 * 384];
        Publish(frame);
        StringAssert.Contains(Encoding.UTF8.GetString((await ReceiveAsync(socket)).Data), "\"id\":\"av1\"");
        var first = (await ReceiveAsync(socket)).Data;
        Assert.AreEqual(Protocol.KeyFrameFlag, first[1]);
        // The AV1 specification's section 6.2.2: type 1 is the sequence header.
        CollectionAssert.Contains(ObuTypes(first.Skip(Protocol.HeaderLength).ToArray()).ToList(), 1);

        // As with H.264: each change comes out at once, or the last one would stay unseen.
        for (var i = 1; i <= 5; i++)
        {
            frame[i * 1000] = 0xFF0000;
            Publish(frame);
            var next = (await ReceiveAsync(socket)).Data;
            Assert.AreEqual(Protocol.VideoKind, next[0]);
        }

        Assert.AreEqual(6, _server.Stats.Frames);
        Assert.IsNull(_server.Stats.Failure);
    }

    [TestMethod]
    public async Task SendsEachChangeAtOnceAndNothingForAnUnchangedPicture()
    {
        using var socket = await ConnectAsync();
        await ReceiveAsync(socket);
        await AnswerAsync(socket, "h264");
        var frame = new int[256 * 384];
        Publish(frame);
        await ReceiveAsync(socket);
        await ReceiveAsync(socket);

        Publish(frame);
        await WaitUntilAsync(() => _server.Stats.Unchanged == 1);

        // Each changed picture yields its own frame: an encoder holding one back would leave the last
        // change unseen for as long as nothing else moved.
        for (var i = 1; i <= 5; i++)
        {
            frame[i * 1000] = 0xFF0000;
            Publish(frame);
            var next = (await ReceiveAsync(socket)).Data;
            Assert.AreEqual(Protocol.VideoKind, next[0]);
            Assert.AreEqual(0, next[1]);
        }

        Assert.AreEqual(6, _server.Stats.Frames);
        Assert.IsNull(_server.Stats.Failure);
    }

    [TestMethod]
    public async Task PassesInputOnAndReleasesItWhenTheClientLeaves()
    {
        using var socket = await ConnectAsync();
        await ReceiveAsync(socket);
        await socket.SendAsync(new ArraySegment<byte>([0x10, 0, 0, 0, 0]), WebSocketMessageType.Binary, true, _timeout.Token);
        await WaitUntilAsync(() => _server.TakeInput().Buttons == 0x10);

        await socket.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, null, _timeout.Token);
        await WaitUntilAsync(() => !_server.HasClient);

        Assert.AreEqual(0, _server.TakeInput().Buttons);
    }

    [TestMethod]
    public async Task RunsAtTheSpeedTheClientAsksForUntilItLeaves()
    {
        using var socket = await ConnectAsync();
        await ReceiveAsync(socket);
        Assert.AreEqual(PlaybackSpeed.Play, _server.Speed);

        await SendTextAsync(socket, "{\"speed\":\"fast\"}");
        await WaitUntilAsync(() => _server.Speed == PlaybackSpeed.FastForward);
        await SendTextAsync(socket, "{\"speed\":\"rewind\"}");
        await WaitUntilAsync(() => _server.Speed == PlaybackSpeed.Rewind);

        // No sound while rewinding: the first to arrive is what is made once playing again.
        _server.PublishAudio(new short[100 * Protocol.Channels], 100);
        await SendTextAsync(socket, "{\"speed\":\"play\"}");
        await WaitUntilAsync(() => _server.Speed == PlaybackSpeed.Play);
        _server.PublishAudio(new short[200 * Protocol.Channels], 200);
        var (_, sound) = await ReceiveAsync(socket);
        Assert.AreEqual(Protocol.HeaderLength + (200 * Protocol.Channels * sizeof(short)), sound.Length);

        await socket.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, null, _timeout.Token);
        await WaitUntilAsync(() => !_server.HasClient);

        Assert.AreEqual(PlaybackSpeed.Play, _server.Speed);
    }

    [TestMethod]
    public async Task SendsNoMoreSoundThanPlaysInRealTime()
    {
        using var socket = await ConnectAsync();
        await ReceiveAsync(socket);

        // A second of fast-forward's sound at four times the speed: each sixtieth brings four frames'.
        const int PerFrame = Protocol.SampleRate / 60;
        var sending = Task.Run(async () =>
        {
            var clock = Stopwatch.StartNew();
            while (clock.Elapsed < TimeSpan.FromSeconds(1))
            {
                for (var i = 0; i < 4; i++)
                {
                    _server.PublishAudio(new short[PerFrame * Protocol.Channels], PerFrame);
                }

                await Task.Delay(16);
            }
        });

        var received = 0;
        using var quiet = new CancellationTokenSource(TimeSpan.FromSeconds(2));
        var buffer = new byte[16384];
        try
        {
            while (true)
            {
                var result = await socket.ReceiveAsync(new ArraySegment<byte>(buffer), quiet.Token);
                received += (result.Count - Protocol.HeaderLength) / (Protocol.Channels * sizeof(short));
            }
        }
        catch (OperationCanceledException)
        {
            // Nothing more is coming.
        }

        await sending;
        // About the second that passed and the burst allowed, not the four seconds made.
        Assert.IsGreaterThan(Protocol.SampleRate / 2, received);
        Assert.IsLessThan(Protocol.SampleRate * 8 / 5, received);
    }

    [TestMethod]
    public async Task ANewerClientTakesOver()
    {
        using var first = await ConnectAsync();
        await ReceiveAsync(first);

        using var second = await ConnectAsync();
        await ReceiveAsync(second);

        var closed = await ReceiveAsync(first);
        Assert.AreEqual(Protocol.ReplacedCloseCode, (int)closed.Result.CloseStatus!);
    }

    // The tool's window disposes the server on BizHawk's UI thread. Cancelling a client's I/O after
    // its listener had closed never returned.
    [TestMethod]
    public async Task DisposingWithAClientConnectedReturns()
    {
        using var socket = await ConnectAsync();
        await ReceiveAsync(socket);
        await AnswerAsync(socket, "av1", "h264");
        Publish(new int[256 * 384]);
        await ReceiveAsync(socket);

        var disposing = Task.Run(_server.Dispose);

        Assert.AreSame(disposing, await Task.WhenAny(disposing, Task.Delay(TimeSpan.FromSeconds(5))));
    }

    private Task AnswerAsync(ClientWebSocket socket, params string[] codecs) => socket.SendAsync(
        new ArraySegment<byte>(Encoding.UTF8.GetBytes($"{{\"codecs\":[{string.Join(",", codecs.Select(c => $"\"{c}\""))}]}}")),
        WebSocketMessageType.Text, true, _timeout.Token);

    private Task SendTextAsync(ClientWebSocket socket, string message) => socket.SendAsync(
        new ArraySegment<byte>(Encoding.UTF8.GetBytes(message)), WebSocketMessageType.Text, true, _timeout.Token);

    // The types of an Annex B stream's NAL units (H.264's Table 7-1), each after a 00 00 01 start code.
    private static IEnumerable<int> NalUnitTypes(byte[] data)
    {
        for (var i = 0; i + 3 < data.Length; i++)
        {
            if (data[i] == 0 && data[i + 1] == 0 && data[i + 2] == 1)
            {
                yield return data[i + 3] & 0x1F;
                i += 2;
            }
        }
    }

    // The types of an AV1 stream's open bitstream units (the AV1 specification's section 5.3).
    private static IEnumerable<int> ObuTypes(byte[] data)
    {
        var at = 0;
        while (at < data.Length)
        {
            int header = data[at++];
            yield return (header >> 3) & 0xF;
            at += (header & 4) != 0 ? 1 : 0;
            if ((header & 2) == 0)
            {
                yield break;
            }

            var size = 0;
            var shift = 0;
            byte next;
            do
            {
                next = data[at++];
                size |= (next & 0x7F) << shift;
                shift += 7;
            }
            while ((next & 0x80) != 0);
            at += size;
        }
    }

    private void Publish(int[] frame) =>
        _server.PublishFrame(frame, 256, 384, new DsScreenSettings(DsLayout.Natural, 0, 0, false));

    private async Task<ClientWebSocket> ConnectAsync()
    {
        var socket = new ClientWebSocket();
        await socket.ConnectAsync(new Uri($"ws://127.0.0.1:{_port}/"), _timeout.Token);
        return socket;
    }

    private async Task<(WebSocketReceiveResult Result, byte[] Data)> ReceiveAsync(ClientWebSocket socket)
    {
        using var message = new MemoryStream();
        var buffer = new byte[8192];
        WebSocketReceiveResult result;
        do
        {
            result = await socket.ReceiveAsync(new ArraySegment<byte>(buffer), _timeout.Token);
            message.Write(buffer, 0, result.Count);
        }
        while (!result.EndOfMessage);

        return (result, message.ToArray());
    }

    private async Task WaitUntilAsync(Func<bool> condition)
    {
        while (!condition())
        {
            await Task.Delay(10, _timeout.Token);
        }
    }
}
