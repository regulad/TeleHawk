using Microsoft.VisualStudio.TestTools.UnitTesting;
using TeleHawk.Server;

namespace TeleHawk.Tests;

[TestClass]
public sealed class DsScreensTests
{
    [TestMethod]
    [DataRow(DsLayout.Natural, 0, false, 256, 384, "0,0,256,192", "0,192,256,192", DisplayName = "natural")]
    [DataRow(DsLayout.Vertical, 0, true, 256, 384, "0,192,256,192", "0,0,256,192", DisplayName = "vertical, inverted")]
    [DataRow(DsLayout.Vertical, 10, false, 256, 394, "0,0,256,192", "0,202,256,192", DisplayName = "vertical with a gap")]
    [DataRow(DsLayout.Horizontal, 0, false, 512, 192, "0,0,256,192", "256,0,256,192", DisplayName = "horizontal")]
    [DataRow(DsLayout.Horizontal, 10, true, 1044, 384, "532,0,512,384", "0,0,512,384", DisplayName = "horizontal, inverted, gap, twice the size")]
    [DataRow(DsLayout.Hybrid, 0, false, 768, 384, "512,0,256,192", "512,192,256,192", DisplayName = "hybrid")]
    [DataRow(DsLayout.Hybrid, 0, true, 768, 384, "512,0,256,192", "512,192,256,192", DisplayName = "hybrid, inverted")]
    [DataRow(DsLayout.Hybrid, 10, false, 782, 394, "526,0,256,192", "526,202,256,192", DisplayName = "hybrid with a gap")]
    [DataRow(DsLayout.Hybrid, 0, false, 1536, 768, "1024,0,512,384", "1024,384,512,384", DisplayName = "hybrid at twice the size")]
    public void FindsBothScreens(DsLayout layout, int gap, bool inverted, int width, int height, string top, string bottom)
    {
        var screens = DsScreens.Locate(new DsScreenSettings(layout, 0, gap, inverted), width, height)!;

        Assert.AreEqual(top, string.Join(",", screens.Top!.Value.ToArray()));
        Assert.AreEqual(bottom, string.Join(",", screens.Bottom!.Value.ToArray()));
    }

    [TestMethod]
    public void KnowsWhichScreenASingleScreenLayoutShows()
    {
        var top = DsScreens.Locate(new DsScreenSettings(DsLayout.TopOnly, 0, 0, false), 512, 384)!;
        var bottom = DsScreens.Locate(new DsScreenSettings(DsLayout.BottomOnly, 0, 0, false), 256, 192)!;

        Assert.IsNull(top.Bottom);
        Assert.AreEqual(2, top.Scale);
        Assert.IsNull(bottom.Top);
    }

    [TestMethod]
    public void ReadsTheStackedPictureTheCoreWritesWithoutOpenGl()
    {
        var screens = DsScreens.Locate(new DsScreenSettings(DsLayout.Hybrid, 0, 0, false), 256, 384)!;

        Assert.AreEqual("0,192,256,192", string.Join(",", screens.Bottom!.Value.ToArray()));
    }

    [TestMethod]
    [DataRow(90, 384, 256, DisplayName = "rotated")]
    [DataRow(0, 300, 300, DisplayName = "a size the settings don't give")]
    public void DoesNotGuess(int rotation, int width, int height) =>
        Assert.IsNull(DsScreens.Locate(new DsScreenSettings(DsLayout.Natural, rotation, 0, false), width, height));
}

[TestClass]
public sealed class ComposedPictureTests
{
    private static readonly DsScreenSettings Hybrid = new(DsLayout.Hybrid, 0, 0, false);

    [TestMethod]
    public void StacksTheTwoScreensAtTwiceTheirSize()
    {
        // A hybrid frame whose column holds one color on top and another below.
        var frame = new int[768 * 384];
        for (var y = 0; y < 384; y++)
        {
            for (var x = 512; x < 768; x++)
            {
                frame[(y * 768) + x] = y < 192 ? 1 : 2;
            }
        }

        var picture = ComposedPicture.From(frame, 768, 384, DsScreens.Locate(Hybrid, 768, 384), null);

        Assert.AreEqual(512, picture.Width);
        Assert.AreEqual(768, picture.Height);
        Assert.AreEqual(1, picture.Pixels[0]);
        Assert.AreEqual(1, picture.Pixels[(383 * 512) + 511]);
        Assert.AreEqual(2, picture.Pixels[384 * 512]);
        Assert.AreEqual(2, picture.Pixels[(767 * 512) + 511]);
    }

    [TestMethod]
    public void SendsTheWholeFrameWhenTheScreensAreNotKnown()
    {
        var picture = ComposedPicture.From(new int[385 * 257], 385, 257, null, null);

        Assert.AreEqual(384, picture.Width);
        Assert.AreEqual(256, picture.Height);
        Assert.IsNull(picture.Bottom);
    }
}

[TestClass]
public sealed class CodecChoiceTests
{
    private static readonly VideoCodec[] Offer = [VideoCodec.Av1, VideoCodec.H264];

    [TestMethod]
    [DataRow("{\"codecs\":[\"av1\",\"h264\"]}", "av1", DisplayName = "the client's first")]
    [DataRow("{\"codecs\":[\"h264\",\"av1\"]}", "h264", DisplayName = "the client's preference wins")]
    [DataRow("{\"codecs\":[\"vp9\",\"h264\"]}", "h264", DisplayName = "one that wasn't offered is skipped")]
    [DataRow("{\"codecs\":[]}", null)]
    [DataRow("{}", null)]
    [DataRow("not json", null)]
    public void TakesTheFirstCodecTheAnswerNamesThatWasOffered(string answer, string? id) =>
        Assert.AreEqual(id, Protocol.ChooseCodec(answer, Offer)?.Id);
}

[TestClass]
public sealed class InputLatchTests
{
    [TestMethod]
    public void ATapBetweenTwoFramesIsHeldForOne()
    {
        var latch = new InputLatch();
        latch.Update(new InputState(0b10, true, 7, 9));
        latch.Update(default);

        var first = latch.Take();
        var second = latch.Take();

        Assert.AreEqual(0b10, first.Buttons);
        Assert.IsTrue(first.Touching);
        Assert.AreEqual(7, first.TouchX);
        Assert.AreEqual(9, first.TouchY);
        Assert.AreEqual(0, second.Buttons);
        Assert.IsFalse(second.Touching);
    }

    [TestMethod]
    public void WhatIsHeldStaysHeldUntilReleased()
    {
        var latch = new InputLatch();
        latch.Update(new InputState(1, false, 0, 0));
        latch.Take();

        Assert.AreEqual(1, latch.Take().Buttons);
        latch.Release();
        Assert.AreEqual(0, latch.Take().Buttons);
    }
}

[TestClass]
public sealed class ProtocolTests
{
    [TestMethod]
    public void ReadsTheWholeInputState()
    {
        Assert.IsTrue(Protocol.TryParseInput([0x01, 0x08, 1, 255, 191], 5, out var state));

        Assert.AreEqual(0x0801, state.Buttons);
        Assert.IsTrue(state.IsPressed(0));
        Assert.IsTrue(state.IsPressed(11));
        Assert.AreEqual(255, state.TouchX);
        Assert.AreEqual(191, state.TouchY);
    }

    [TestMethod]
    public void RefusesTheWrongLengthAndAStylusBelowTheScreen()
    {
        Assert.IsFalse(Protocol.TryParseInput([0, 0, 0, 0, 0], 4, out _));
        Assert.IsFalse(Protocol.TryParseInput([0, 0, 1, 0, 192], 5, out _));
    }

    [TestMethod]
    public void EveryButtonFitsTheMask() => Assert.IsLessThanOrEqualTo(16, Protocol.Buttons.Count);
}

[TestClass]
public sealed class AccessRulesTests
{
    [TestMethod]
    [DataRow("127.0.0.1:20138")]
    [DataRow("[::1]:20138")]
    [DataRow("localhost:20138")]
    [DataRow("pc.tail0000.ts.net")]
    public void AllowsLoopbackAndTailnetHosts(string host) => Assert.IsTrue(AccessRules.HostAllowed(host));

    [TestMethod]
    [DataRow("attacker.example")]
    [DataRow("127.0.0.1.attacker.example")]
    [DataRow("attacker.example/pc.tail0000.ts.net")]
    [DataRow("")]
    [DataRow(null)]
    public void RefusesOtherHosts(string? host) => Assert.IsFalse(AccessRules.HostAllowed(host));

    [TestMethod]
    [DataRow("https://pc.tail0000.ts.net", "pc.tail0000.ts.net", true)]
    [DataRow("http://127.0.0.1:20138", "127.0.0.1:20138", true)]
    [DataRow(null, "127.0.0.1:20138", true)]
    [DataRow("http://127.0.0.1:3000", "127.0.0.1:20138", false)]
    [DataRow("https://attacker.example", "pc.tail0000.ts.net", false)]
    [DataRow("null", "127.0.0.1:20138", false)]
    public void RequiresTheOriginToNameTheHost(string? origin, string host, bool allowed) =>
        Assert.AreEqual(allowed, AccessRules.OriginAllowed(origin, host));
}
