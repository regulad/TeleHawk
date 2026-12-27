using System.Threading;

namespace TeleHawk.Server;

/// <summary>Running totals for the tool's window.</summary>
public sealed class ServerStats
{
    private long _frames;
    private long _unchanged;
    private long _bytes;
    private long _encodeTicks;
    private volatile string? _picture;
    private volatile string? _failure;

    public long Frames => Interlocked.Read(ref _frames);

    public long Unchanged => Interlocked.Read(ref _unchanged);

    public double AverageFrameKilobytes => Frames == 0 ? 0 : Interlocked.Read(ref _bytes) / 1000.0 / Frames;

    public double AverageEncodeMilliseconds =>
        Frames == 0 ? 0 : TimeSpan.FromTicks(Interlocked.Read(ref _encodeTicks)).TotalMilliseconds / Frames;

    /// <summary>What is being sent, or null before the first picture.</summary>
    public string? Picture => _picture;

    /// <summary>Why the last session ended, if it wasn't the client leaving.</summary>
    public string? Failure => _failure;

    internal void CountFrame(int bytes, TimeSpan encode)
    {
        Interlocked.Increment(ref _frames);
        Interlocked.Add(ref _bytes, bytes);
        Interlocked.Add(ref _encodeTicks, encode.Ticks);
    }

    internal void CountUnchanged() => Interlocked.Increment(ref _unchanged);

    internal void Describe(int frameWidth, int frameHeight, ComposedPicture picture, VideoCodec codec, bool unrecognized)
    {
        _failure = null;
        _picture = $"{frameWidth}x{frameHeight} from BizHawk, {picture.Width}x{picture.Height} sent as {codec.Name}"
            + (unrecognized ? " (rotated screens aren't supported: the whole picture, without touch)" : "");
    }

    internal void Fail(string message) => _failure = message;
}
