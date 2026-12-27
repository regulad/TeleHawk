namespace TeleHawk.Server;

/// <summary>What a client holds down: buttons as a mask over <see cref="Protocol.Buttons"/>, and the stylus.</summary>
public readonly struct InputState(ushort buttons, bool touching, byte touchX, byte touchY)
{
    public ushort Buttons { get; } = buttons;

    public bool Touching { get; } = touching;

    public byte TouchX { get; } = touchX;

    public byte TouchY { get; } = touchY;

    public bool IsPressed(int bit) => (Buttons & (1 << bit)) != 0;
}

/// <summary>
/// Hands network input to the emulator one frame at a time. A tap that starts and ends between two
/// frames is still held for one, so that a quick press is never lost.
/// </summary>
public sealed class InputLatch
{
    private readonly object _gate = new();
    private InputState _current;
    private InputState _tap;
    private ushort _pressed;

    public void Update(InputState state)
    {
        lock (_gate)
        {
            _current = state;
            _pressed |= state.Buttons;
            if (state.Touching)
            {
                _tap = state;
            }
        }
    }

    /// <summary>The input for the next frame.</summary>
    public InputState Take()
    {
        lock (_gate)
        {
            var touch = _current.Touching ? _current : _tap;
            var taken = new InputState((ushort)(_current.Buttons | _pressed), touch.Touching, touch.TouchX, touch.TouchY);
            _pressed = 0;
            _tap = default;
            return taken;
        }
    }

    public void Release()
    {
        lock (_gate)
        {
            _current = default;
            _tap = default;
            _pressed = 0;
        }
    }
}
