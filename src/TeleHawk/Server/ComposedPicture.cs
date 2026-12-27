namespace TeleHawk.Server;

/// <summary>
/// The picture that gets encoded: the two screens cut out of BizHawk's frame and stacked, top over
/// bottom, so that it has one arrangement whatever the user's layout is.
/// </summary>
public sealed class ComposedPicture
{
    // H.264 keeps color at half resolution. With each DS pixel at least 2x2, every one keeps its own.
    private const int MinimumScale = 2;

    private ComposedPicture(int[] pixels, int width, int height, PixelRect? top, PixelRect? bottom)
    {
        Pixels = pixels;
        Width = width;
        Height = height;
        Top = top;
        Bottom = bottom;
    }

    public int[] Pixels { get; }

    public int Width { get; }

    public int Height { get; }

    public PixelRect? Top { get; }

    public PixelRect? Bottom { get; }

    /// <summary>Whether two pictures have the same arrangement, and so can share an encoder.</summary>
    public bool SameShape(ComposedPicture other) =>
        Width == other.Width && Height == other.Height && Top == other.Top && Bottom == other.Bottom;

    public bool SamePixels(ComposedPicture other)
    {
        if (!SameShape(other))
        {
            return false;
        }

        for (var i = 0; i < Width * Height; i++)
        {
            if (Pixels[i] != other.Pixels[i])
            {
                return false;
            }
        }

        return true;
    }

    /// <param name="frame">BizHawk's frame buffer: one 0xAARRGGBB value per pixel, row by row.</param>
    /// <param name="frameWidth">The frame's width.</param>
    /// <param name="frameHeight">The frame's height.</param>
    /// <param name="screens">Where the screens are. Null sends the whole frame as the top screen.</param>
    /// <param name="reuse">A buffer to write into, if it is the right size.</param>
    public static ComposedPicture From(int[] frame, int frameWidth, int frameHeight, DsScreens? screens, int[]? reuse)
    {
        if (screens is null)
        {
            // Even sides, which H.264 needs.
            var wholeWidth = frameWidth & ~1;
            var wholeHeight = frameHeight & ~1;
            var whole = Buffer(reuse, wholeWidth * wholeHeight);
            for (var y = 0; y < wholeHeight; y++)
            {
                Array.Copy(frame, y * frameWidth, whole, y * wholeWidth, wholeWidth);
            }

            return new ComposedPicture(whole, wholeWidth, wholeHeight, new PixelRect(0, 0, wholeWidth, wholeHeight), null);
        }

        var scale = Math.Max(screens.Scale, MinimumScale);
        var width = DsScreens.ScreenWidth * scale;
        var height = DsScreens.ScreenHeight * scale;
        var count = (screens.Top is null ? 0 : 1) + (screens.Bottom is null ? 0 : 1);
        var pixels = Buffer(reuse, width * height * count);

        var used = 0;
        PixelRect? Place(PixelRect? source)
        {
            if (source is not { } from)
            {
                return null;
            }

            var to = new PixelRect(0, used, width, height);
            Enlarge(frame, frameWidth, from, pixels, to);
            used += height;
            return to;
        }

        var top = Place(screens.Top);
        var bottom = Place(screens.Bottom);
        return new ComposedPicture(pixels, width, height * count, top, bottom);
    }

    private static int[] Buffer(int[]? reuse, int length) => reuse?.Length == length ? reuse : new int[length];

    // Nearest neighbor, which keeps pixel art sharp.
    private static void Enlarge(int[] frame, int frameWidth, PixelRect from, int[] pixels, PixelRect to)
    {
        for (var y = 0; y < to.Height; y++)
        {
            var source = ((from.Y + (y * from.Height / to.Height)) * frameWidth) + from.X;
            var target = ((to.Y + y) * to.Width) + to.X;
            if (from.Width == to.Width)
            {
                Array.Copy(frame, source, pixels, target, to.Width);
                continue;
            }

            for (var x = 0; x < to.Width; x++)
            {
                pixels[target + x] = frame[source + (x * from.Width / to.Width)];
            }
        }
    }
}
