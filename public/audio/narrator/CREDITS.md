# HiLo narrator clips

Pre-generated German narrator announcements for the TV table. The clips are static assets in this folder and are played offline by the TV client (`audio/narrator/<name>.mp3`). No TTS service is called at runtime.

## Voice and license

- **Voice:** Thorsten Müller, German male, medium quality (`de_DE-thorsten_cc0-medium`).
- **Model:** [`Thorsten-Voice/Piper-Thorsten-CC0`](https://huggingface.co/Thorsten-Voice/Piper-Thorsten-CC0), file `onnx/de_DE-thorsten_cc0-medium.onnx` (+ `.onnx.json`).
- **License:** **CC0 1.0 Universal (public domain)**. The model card states that the voice was trained exclusively on Thorsten Müller's own CC0 recordings ("You can use it for any purpose, including commercial use, without attribution"). No non-commercial or lessac-based voice was used.
- **Engine:** Piper TTS 1.9.2 (MIT), onnxruntime 1.32.0. Synthesis in `/tmp`, nothing added to the repository dependencies.

## Processing chain

Raw Piper output (22050 Hz mono, `length_scale=1.06`, `noise_scale=0.667`, `noise_w_scale=0.8`), then FFmpeg (imageio-ffmpeg 0.8.2, FFmpeg n9.0.2):

1. Trim leading silence (`silenceremove -48 dB`, 30 ms) and trailing silence (60 ms).
2. Deepen the voice by about 2.4 semitones: `asetrate=22050*0.87, aresample=48000, atempo=1/0.87` (pitch stays lower, pace stays natural).
3. Warm, dark narrator EQ: `highpass 42 Hz`, `+4.5 dB @ 105 Hz`, `+2.2 dB @ 230 Hz`, `+1.2 dB @ 2.6 kHz`, `-2.5 dB @ 6.8 kHz`.
4. Gentle compression (`-18 dB`, ratio 3, attack 12 ms, release 180 ms, makeup 2 dB).
5. Subtle small-room echo (`aecho=0.82:0.6:58|118:0.14|0.085`).
6. Soft limiter (`0.89`), Loudness normalisation `I=-16 LUFS`, `TP=-1.5 dBTP`, `LRA=7`.
7. 25 ms fade-in, 100 ms fade-out, resample to 24 kHz mono, MP3 via libmp3lame at 56 kbps.

## Clips

| File | Spoken text | Duration | Size |
| --- | --- | --- | --- |
| `start.mp3` | Das Spiel beginnt. Deckt eure Startkarten auf. | 3.03 s | 21.9 KB |
| `round.mp3` | Neue Runde. Deckt eure Startkarten auf. | 2.74 s | 19.9 KB |
| `newgame.mp3` | Neues Spiel! Deckt eure Startkarten auf. | 2.89 s | 20.9 KB |
| `lastround.mp3` | Achtung! Die letzte Karte wurde aufgedeckt. Jeder hat noch einen Zug! | 4.04 s | 29.0 KB |
| `hilo.mp3` | HiLo! Drei gleiche Farben werden abgeräumt! | 3.10 s | 22.4 KB |
| `hilochoice.mp3` | HiLo! Wähle am Handy die Richtung! | 2.36 s | 17.2 KB |
| `roundend.mp3` | Die Runde ist zu Ende. Die Punkte werden gezählt! | 2.87 s | 20.7 KB |
| `double.mp3` | Verdoppelt! | 0.74 s | 5.8 KB |
| `win.mp3` | Das Spiel ist vorbei! Der Sieger steht fest! | 2.71 s | 19.6 KB |
| `tie.mp3` | Das Spiel ist vorbei! Gleichstand! | 2.16 s | 15.7 KB |

Total: about 193 KB (24 kHz mono MP3, 56 kbps, peak at or below -1.7 dBFS, integrated loudness -16 LUFS).

Player names are not baked into the clips. The TV says the name visually in its banner and, if the device provides a German Web-Speech voice, may speak the full sentence including the name; otherwise the pre-generated clip is used. "HiLo" is written as-is; Piper phonemises it as "hai-lo".
