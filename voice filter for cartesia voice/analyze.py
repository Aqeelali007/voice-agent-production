import sys, json, numpy as np, librosa, parselmouth
from parselmouth.praat import call

def analyze(path):
    snd = parselmouth.Sound(path)
    y, sr = librosa.load(path, sr=None)
    dur = len(y) / sr
    out = {"file": path, "sr": sr, "dur_s": round(dur, 2)}

    # Pitch
    pitch = snd.to_pitch_ac(time_step=0.01, pitch_floor=75, pitch_ceiling=500)
    f0 = pitch.selected_array["frequency"]; f0 = f0[f0 > 0]
    st = 12 * np.log2(f0 / 100)
    out.update(f0_mean=round(float(np.mean(f0)), 1), f0_median=round(float(np.median(f0)), 1),
               f0_p5=round(float(np.percentile(f0, 5)), 1), f0_p95=round(float(np.percentile(f0, 95)), 1),
               range_st=round(float(np.percentile(st, 95) - np.percentile(st, 5)), 2),
               f0_sd_st=round(float(np.std(st)), 2))
    out["pitch_track"] = pitch.selected_array["frequency"].tolist()

    # Voice quality
    pp = call(snd, "To PointProcess (periodic, cc)", 75, 500)
    out["jitter_local_pct"] = round(100 * call(pp, "Get jitter (local)", 0, 0, 0.0001, 0.02, 1.3), 2)
    out["shimmer_local_pct"] = round(100 * call([snd, pp], "Get shimmer (local)", 0, 0, 0.0001, 0.02, 1.3, 1.6), 2)
    harm = call(snd, "To Harmonicity (cc)", 0.01, 75, 0.1, 1.0)
    out["hnr_db"] = round(call(harm, "Get mean", 0, 0), 1)

    # Spectrum (limit to 0-4 kHz for fair comparison)
    S = np.abs(librosa.stft(y, n_fft=512 if sr <= 16000 else 2048)) ** 2
    freqs = librosa.fft_frequencies(sr=sr, n_fft=512 if sr <= 16000 else 2048)
    nf = 512 if sr <= 16000 else 2048; rms = librosa.feature.rms(S=np.sqrt(S), frame_length=nf)[0]
    voiced = rms > np.percentile(rms, 40)
    spec = S[:, voiced].mean(axis=1)
    band = freqs <= 3800
    cen = float((freqs[band] * spec[band]).sum() / spec[band].sum())
    out["centroid_0_3.8k_hz"] = round(cen)
    def bandE(lo, hi): m = (freqs >= lo) & (freqs < hi); return 10 * np.log10(spec[m].sum() + 1e-12)
    out["tilt_0-1k_vs_1-3.8k_db"] = round(bandE(0, 1000) - bandE(1000, 3800), 1)
    out["low_0-300_vs_300-1k_db"] = round(bandE(50, 300) - bandE(300, 1000), 1)
    if sr > 16000:
        out["energy_above_4k_db_rel"] = round(bandE(4000, sr / 2) - bandE(0, 4000), 1)
    out["spectrum"] = {"f": freqs[band].tolist(), "db": (10 * np.log10(spec[band] + 1e-12)).tolist()}

    # Intensity, pauses, noise floor
    inten = snd.to_intensity(minimum_pitch=75, time_step=0.01)
    I = inten.values[0]
    floor, peak = np.percentile(I, 5), np.percentile(I, 95)
    out["noise_floor_db"] = round(float(floor), 1); out["speech_db_p95"] = round(float(peak), 1)
    out["snr_proxy_db"] = round(float(peak - floor), 1)
    thr = peak - 25
    sil = I < thr
    pauses, run = [], 0
    for s in sil:
        if s: run += 1
        else:
            if run * 0.01 >= 0.15: pauses.append(round(run * 0.01, 2))
            run = 0
    out["internal_pauses_s"] = pauses[1:] if pauses and not sil[0] is False else pauses
    out["pauses_all"] = pauses
    # syllable nuclei approx: peaks in intensity among voiced frames
    from scipy.signal import find_peaks
    pk, _ = find_peaks(I, height=peak - 12, prominence=2, distance=8)
    times = pk * 0.01
    vt = np.array([pitch.get_value_at_time(t) for t in times])
    nsyl = int(np.sum(~np.isnan(vt) & (vt > 0)))
    speech_time = float(np.sum(~sil) * 0.01)
    out["syllables_est"] = nsyl
    out["speech_time_s"] = round(speech_time, 2)
    out["syl_per_s_articulation"] = round(nsyl / speech_time, 2)
    out["intensity_track"] = I.tolist()
    return out

res = [analyze(p) for p in sys.argv[1:]]
json.dump(res, open("results.json", "w"), default=float)
for r in res:
    print({k: v for k, v in r.items() if k not in ("pitch_track", "spectrum", "intensity_track")})
