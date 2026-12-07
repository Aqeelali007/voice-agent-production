import sys, json, numpy as np, parselmouth
from scipy.signal import find_peaks

def deep(path):
    snd = parselmouth.Sound(path)
    pt = snd.to_pitch_ac(time_step=0.01, pitch_floor=70, pitch_ceiling=400)
    f0 = pt.selected_array["frequency"]; T = pt.xs()
    inten = snd.to_intensity(minimum_pitch=70, time_step=0.01)
    It = inten.xs(); I = inten.values[0]
    Ii = np.interp(T, It, I)
    peak = np.percentile(I, 95)
    speech = Ii > peak - 25
    v = f0 > 0
    st = np.full_like(f0, np.nan); st[v] = 12 * np.log2(f0[v] / 100)
    med = np.nanmedian(st)
    r = {"file": path}
    r["fry_pct"] = round(100 * np.mean(f0[v] < 90), 1)

    # phrases: speech runs separated by >=150ms silence
    phrases, start, gap = [], None, 0
    for i, s in enumerate(speech):
        if s:
            if start is None: start = i
            gap = 0
        elif start is not None:
            gap += 1
            if gap >= 15:
                phrases.append((start, i - gap)); start = None; gap = 0
    if start is not None: phrases.append((start, len(speech) - 1))
    phrases = [p for p in phrases if (p[1] - p[0]) > 20]
    P = []
    for a, b in phrases:
        seg = st[a:b + 1]; tt = T[a:b + 1]; m = ~np.isnan(seg)
        if m.sum() < 10: continue
        slope = np.polyfit(tt[m], seg[m], 1)[0]
        vs = seg[m]
        n = max(3, len(vs) // 5)
        P.append(dict(t0=round(T[a], 2), t1=round(T[b], 2), dur=round(T[b] - T[a], 2),
                      start_st=round(np.median(vs[:n]) - med, 1), end_st=round(np.median(vs[-n:]) - med, 1),
                      max_st=round(vs.max() - med, 1), min_st=round(vs.min() - med, 1),
                      range=round(np.percentile(vs, 95) - np.percentile(vs, 5), 1), slope_st_s=round(slope, 1)))
    r["phrases"] = P

    # syllable nuclei: intensity peaks within speech & voiced
    pk, _ = find_peaks(Ii, height=peak - 14, prominence=2.5, distance=7)
    pk = [p for p in pk if v[p]]
    syl_t = T[pk]; syl_I = Ii[pk]; syl_st = st[pk] - med
    r["n_syl"] = len(pk)
    r["syl_intensity_sd_db"] = round(float(np.std(syl_I)), 2)
    r["syl_pitch_sd_st"] = round(float(np.nanstd(syl_st)), 2)
    # pitch accents: syllables >= 3 st above phrase baseline (median)
    r["accents_3st"] = int(np.sum(syl_st >= 3)); r["accents_5st"] = int(np.sum(syl_st >= 5))
    speech_time = speech.sum() * 0.01
    r["accents_per_s"] = round(r["accents_3st"] / speech_time, 2)
    r["speech_time_s"] = round(float(speech_time), 2)
    r["artic_rate_syl_s"] = round(len(pk) / speech_time, 2)
    r["speech_ratio_pct"] = round(100 * speech_time / snd.duration, 1)
    # rhythm: inter-syllable intervals within phrases
    iv = np.diff(syl_t); iv = iv[iv < 0.45]
    r["isi_mean_ms"] = round(1000 * iv.mean()); r["isi_cv"] = round(float(iv.std() / iv.mean()), 2)
    npvi = 100 * np.mean([abs(a - b) / ((a + b) / 2) for a, b in zip(iv[:-1], iv[1:])])
    r["nPVI"] = round(float(npvi), 1)
    # pitch velocity (st/s) on voiced continuous frames
    d = np.diff(st) / 0.01; d = d[~np.isnan(d)]; d = d[np.abs(d) < 150]
    r["pitch_velocity_p90_st_s"] = round(float(np.percentile(np.abs(d), 90)), 1)
    # intensity modulation rate
    r["intensity_sd_speech_db"] = round(float(np.std(Ii[speech])), 2)
    r["phrase_final_falls"] = sum(1 for p in P if p["end_st"] < p["start_st"] - 1)
    r["phrase_final_rises"] = sum(1 for p in P if p["end_st"] > p["start_st"] + 1)
    r["_syl"] = list(zip(np.round(syl_t, 2).tolist(), np.round(syl_st, 1).tolist(), np.round(syl_I, 1).tolist()))
    return r

for p in sys.argv[1:]:
    r = deep(p)
    print("=====", p)
    for k, v in r.items():
        if k == "phrases":
            for q in v: print("   phrase", q)
        elif k != "_syl": print(f"  {k}: {v}")
    json.dump(r, open(p + ".deep.json", "w"), default=float)
