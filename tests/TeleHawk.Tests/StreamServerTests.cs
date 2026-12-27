using System.IO;
using System.Linq;
using System.Net;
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

        Publish(new int[256 * 384]);
        var video = Encoding.UTF8.GetString((await ReceiveAsync(socket)).Data);
        StringAssert.Contains(video, "\"type\":\"video\",\"codec\":\"avc1.64");
        StringAssert.Contains(video, "\"width\":512,\"height\":768");
        StringAssert.Contains(video, "\"bottom\":[0,384,512,384]");

        // The very first picture comes straight out, as a keyframe with its parameter sets.
        var first = (await ReceiveAsync(socket)).Data;
        Assert.AreEqual(Protocol.VideoKind, first[0]);
        Assert.AreEqual(Protocol.KeyFrameFlag, first[1]);
        var units = AnnexB.Units(first.Skip(Protocol.HeaderLength).ToArray()).Select(unit => unit.Type).ToList();
        CollectionAssert.Contains(units, AnnexB.SequenceParameterSet);
        CollectionAssert.Contains(units, AnnexB.InstantaneousDecoderRefresh);

        _server.PublishAudio([1, -1], 1);
        var audio = (await ReceiveAsync(socket)).Data;
        CollectionAssert.AreEqual(new byte[] { Protocol.AudioKind, 0, 1, 0, 0xFF, 0xFF }, audio);
    }

    [TestMethod]
    public async Task SendsEachChangeAtOnceAndNothingForAnUnchangedPicture()
    {
        using var socket = await ConnectAsync();
        await ReceiveAsync(socket);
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
        Publish(new int[256 * 384]);

        var disposing = Task.Run(_server.Dispose);

        Assert.AreSame(disposing, await Task.WhenAny(disposing, Task.Delay(TimeSpan.FromSeconds(5))));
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
