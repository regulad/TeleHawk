using System.Linq;
using System.Web.Script.Serialization;

namespace TeleHawk.Server;

/// <summary>
/// The wire protocol of the WebSocket. A client learns every value here from the server's messages,
/// so that none of it is written down a second time on its side.
/// </summary>
/// <remarks>
/// Codecs are agreed first, as an offer and an answer: the hello message offers what this PC can
/// encode, best first, and the client answers with a text message, <c>{"codecs": [ids]}</c>, of what
/// it can decode, its own preference first. The server sends the first of those it offered.
/// Server to client: text messages are JSON (hello once, then video before the first frame and
/// whenever the picture's arrangement changes). A binary message is a kind byte and a flags byte,
/// which keeps the payload 16-bit aligned, then either one encoded frame (an H.264 access unit in
/// Annex B form, or an AV1 temporal unit) or interleaved signed 16-bit little-endian stereo samples.
/// Client to server: binary messages of <see cref="InputLength"/> bytes holding the whole input
/// state: a little-endian 16-bit button mask, whether the stylus is down, and its x and y. A text
/// message, <c>{"speed": "rewind"}</c>, "play" or "fast", says how the game should run until the next
/// one; a new client starts at play.
/// </remarks>
public static class Protocol
{
    // Generated with PowerShell 7.6.11's `Get-Random -Minimum 20000 -Maximum 32768`.
    public const int DefaultPort = 20138;

    public const byte VideoKind = 1;
    public const byte AudioKind = 2;
    public const byte KeyFrameFlag = 1;
    public const int HeaderLength = 2;
    public const int InputLength = 5;

    /// <summary>Sent to a client when a newer one takes over. RFC 6455 reserves 4000-4999 for applications.</summary>
    public const int ReplacedCloseCode = 4000;

    // BizHawk's sound providers emit 44.1 kHz 16-bit stereo (ISoundProvider's convention).
    public const int SampleRate = 44100;
    public const int Channels = 2;

    /// <summary>BizHawk's names for the DS buttons. A button's index is its bit in the input mask.</summary>
    public static readonly IReadOnlyList<string> Buttons =
        ["Up", "Down", "Left", "Right", "A", "B", "X", "Y", "L", "R", "Start", "Select"];

    public static string Hello(IReadOnlyList<VideoCodec> offer) => Json(new
    {
        type = "hello",
        kinds = new { video = VideoKind, audio = AudioKind },
        headerLength = HeaderLength,
        keyFrameFlag = KeyFrameFlag,
        replacedCloseCode = ReplacedCloseCode,
        sampleRate = SampleRate,
        buttons = Buttons,
        touchWidth = DsScreens.ScreenWidth,
        touchHeight = DsScreens.ScreenHeight,
        offer = offer.Select(codec => new
        {
            id = codec.Id,
            codec = codec.WebCodecs,
            width = VideoCodec.ProbeWidth,
            height = VideoCodec.ProbeHeight,
        }),
    });

    /// <param name="codec">The codec of the stream that follows.</param>
    /// <param name="picture">The arrangement of the encoded picture.</param>
    public static string Video(VideoCodec codec, ComposedPicture picture) => Json(new
    {
        type = "video",
        id = codec.Id,
        codec = codec.WebCodecs,
        width = picture.Width,
        height = picture.Height,
        colorSpace = VideoEncoder.ColorSpace,
        top = picture.Top?.ToArray(),
        bottom = picture.Bottom?.ToArray(),
    });

    /// <summary>
    /// The codec to send, from a client's answer: the first it names that was offered, or null if the
    /// message isn't an answer or names none.
    /// </summary>
    public static VideoCodec? ChooseCodec(string answer, IReadOnlyList<VideoCodec> offer) =>
        Parse(answer)?.codecs?
            .Select(id => offer.FirstOrDefault(codec => codec.Id == id))
            .FirstOrDefault(codec => codec is not null);

    /// <summary>The speed a client's text message asks for, or null if it asks for none.</summary>
    public static PlaybackSpeed? ParseSpeed(string message) => Parse(message)?.speed switch
    {
        "rewind" => PlaybackSpeed.Rewind,
        "play" => PlaybackSpeed.Play,
        "fast" => PlaybackSpeed.FastForward,
        _ => null,
    };

    public static bool TryParseInput(byte[] message, int count, out InputState state)
    {
        // Any byte is a valid x, since the screen is 256 wide; a y can be out of range.
        if (count != InputLength || message[4] >= DsScreens.ScreenHeight)
        {
            state = default;
            return false;
        }

        state = new InputState((ushort)(message[0] | (message[1] << 8)), message[2] != 0, message[3], message[4]);
        return true;
    }

    private static string Json(object message) => new JavaScriptSerializer().Serialize(message);

    private static ClientMessage? Parse(string message)
    {
        try
        {
            return new JavaScriptSerializer().Deserialize<ClientMessage>(message);
        }
        catch (Exception e) when (e is ArgumentException or InvalidOperationException)
        {
            return null;
        }
    }

    // Filled by the deserializer, which matches the JSON's names.
    private sealed class ClientMessage
    {
        public string[]? codecs { get; set; }

        public string? speed { get; set; }
    }
}
