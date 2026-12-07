# Re-recording the cloned voice

The voice filter (EQ, compressor, limiter) cannot remove the excited melody or vocal fry that are baked into
a clone. Fix those at the source with a new recording.

## Recording recipe

- Length: 30-60 s. Only Sonic 3.6+ uses up to 60 s; older models use only the first 10 s, so the first 10 s
  must already be the target delivery.
- Delivery: a relaxed support agent on their 50th call. Statements fall at the end. About one stressed word
  per sentence, small lifts (3-5 semitones at most). About 0.3 s pause between sentences. No
  over-enunciation, no "radio voice", no smiling upward endings.
- Do not trail off into a croak at sentence ends: keep enough breath to finish in the normal voice.
- Quiet room, no echo, one speaker, mic 15-20 cm away, no music.
- Clone in the same language as the recording. Name the clone with a version, e.g. `agent-male-v2`.

## Acceptance targets

For a generated 15-20 s test sentence from the new clone (speed 0.88, emotion neutral):

| Metric | Target |
|---|---|
| Pitch SD (syllables) | 2.5 semitones or less |
| Big pitch jumps of 3+ semitones | 0.7 per second or less |
| Vocal fry | under 2% |
| Speech ratio (talking time) | 65-75% |
| Phrases per 10 s | 4-6 |

## Measuring

The scripts are in `voice filter for cartesia voice/`. They need librosa, praat-parselmouth, numpy and scipy,
so run them in your own Python environment, not the voice service's venv. Both take WAV files and write their
JSON next to where you run them (`analyze.py` writes `results.json` in the current folder, `deep.py` writes
`<file>.deep.json`).

```
pip install librosa praat-parselmouth numpy scipy
cd "voice filter for cartesia voice"
python analyze.py clip.wav          # pitch, voice quality, spectrum, loudness
python deep.py clip.wav             # fry %, phrases, syllable pitch jumps
```

Compare the numbers with the table above.
