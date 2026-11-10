# Voice catalogue

`sarvam.json`: every Sarvam TTS speaker id, by the model it works with (`bulbul:v4-flash`, `bulbul:v3`). Read by the
dashboard (voice library, voice picker) and the voice service (`services/voice/voice/voices.py`, which picks the model).

Sarvam has no list-voices API. To refresh, POST `/text-to-speech` with speaker `"x"` for each model and copy the list of
accepted speakers from the error (2026-11-10: 224 `bulbul:v4-flash`, 37 `bulbul:v3`).
