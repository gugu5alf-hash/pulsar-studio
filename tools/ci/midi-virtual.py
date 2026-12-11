# Puerto MIDI virtual para la CI (macOS CoreMIDI / Linux ALSA): crea la fuente "Pulsar CI MIDI" y envía
# una nota La4 cada segundo durante N segundos, para comprobar que la app recibe MIDI de verdad del sistema.
import sys, time
import rtmidi
secs = float(sys.argv[1]) if len(sys.argv) > 1 else 300
out = rtmidi.MidiOut()
out.open_virtual_port("Pulsar CI MIDI")
print("puerto virtual abierto", flush=True)
t0 = time.time()
while time.time() - t0 < secs:
    out.send_message([0x90, 69, 100]); time.sleep(0.5)
    out.send_message([0x80, 69, 0]); time.sleep(0.5)
