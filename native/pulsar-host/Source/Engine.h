// Motor de audio nativo de Pulsar Studio (sólo escritorio).
//
// Reparto de trabajo:
//  · La interfaz (JS) sigue siendo quien decide QUÉ suena y CUÁNDO: el planificador con look-ahead, los patrones,
//    el mapa de tempo y la automatización (src/audio/playback.ts) generan eventos con su instante en segundos
//    del reloj de este motor, exactamente igual que con Web Audio.
//  · Este motor hace el DSP: voces (sampler, Tri-Synth, instrumentos multisample, plugins VST3/AU dentro del
//    mismo proceso), canales, mixer con enrutado y PDC, efectos, automatización con la misma semántica que los
//    AudioParam de Web Audio, metrónomo, medidores, grabación de la entrada y render offline.
//  · El dispositivo lo abre JUCE: ASIO / WASAPI (compartido, exclusivo, baja latencia) / DirectSound en Windows,
//    CoreAudio en macOS, ALSA / JACK en Linux (PipeWire a través de su capa JACK o ALSA).
//
// Las fórmulas (biquads, panoramizador, normalización de la convolución, curva del distorsionador, envolventes)
// siguen la especificación de Web Audio para que el resultado sea el mismo que en la versión web.
#pragma once
#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_audio_devices/juce_audio_devices.h>
#include <juce_dsp/juce_dsp.h>
#include <array>
#include <atomic>
#include <chrono>
#include <map>
#include <memory>
#include <vector>
#include <functional>
#include <set>

namespace pe
{
using namespace juce;

//==============================================================================
// Parámetro con línea de tiempo al estilo AudioParam (set / rampa lineal / rampa exponencial / target / cancel)
struct Param
{
    enum Type { Set, Linear, Expo, Target };
    struct Ev { int64 f; Type type; double v; double tau; };
    double value = 0;
    std::vector<Ev> evs;
    int64 prevF = 0; double prevV = 0; // último evento consumido (inicio de una rampa)
    Ev* target = nullptr; Ev curTarget {};
    bool hasTarget = false;

    Param() = default;
    explicit Param (double v) : value (v), prevV (v) {}

    void insert (Ev e)
    {
        auto it = evs.begin();
        while (it != evs.end() && it->f <= e.f) ++it;
        evs.insert (it, e);
    }
    void cancel (int64 f)
    {
        evs.erase (std::remove_if (evs.begin(), evs.end(), [f] (const Ev& e) { return e.f >= f; }), evs.end());
        if (hasTarget && curTarget.f >= f) hasTarget = false;
    }
    /** Igual que AudioParam.cancelAndHoldAtTime: el valor que habría en `f` se mantiene (una rampa en curso
        se recorta en `f` con el mismo tipo; una curva setTarget se fija en `f`). */
    void cancelHold (int64 f)
    {
        Param c = *this;
        int64 t = lastT == INT64_MIN ? (evs.empty() ? f : jmin (f, evs.front().f)) : lastT + 1;
        double hold = c.value;
        for (; t <= f; ++t) hold = c.tick (t);
        Type rampType = Set;
        for (auto& e : evs) if (e.f >= f) { if (e.f > f && (e.type == Linear || e.type == Expo)) rampType = e.type; break; }
        cancel (f);
        if (rampType == Set) setAt (f, hold); else insert ({ f, rampType, hold, 0 });
    }
    void setAt (int64 f, double v)            { insert ({ f, Set, v, 0 }); }
    void linearTo (int64 f, double v)         { insert ({ f, Linear, v, 0 }); }
    void expoTo (int64 f, double v)           { insert ({ f, Expo, v, 0 }); }
    void targetAt (int64 f, double v, double tauFrames) { insert ({ f, Target, v, jmax (1e-9, tauFrames) }); }
    /** Igual que smooth() de graph.ts: cancelScheduledValues + setTargetAtTime. */
    void smooth (int64 f, double v, double tauFrames) { cancel (f); targetAt (f, v, tauFrames); }
    void setNow (double v) { evs.clear(); hasTarget = false; value = prevV = v; }

    bool idle() const { return evs.empty() && ! hasTarget; }

    /** Valor en el frame `t` (llamar con t creciente, de uno en uno). */
    int64 lastT = INT64_MIN;
    double tick (int64 t)
    {
        lastT = t;
        for (;;)
        {
            if (evs.empty()) break;
            auto& e = evs.front();
            if (e.type == Set || e.type == Target)
            {
                if (e.f > t) break;
                if (e.type == Set) { value = e.v; hasTarget = false; }
                else { curTarget = e; hasTarget = true; }
                prevF = e.f; prevV = value;
                evs.erase (evs.begin());
                continue;
            }
            // rampas: activas desde el evento anterior hasta e.f
            if (t >= e.f) { value = e.v; prevF = e.f; prevV = value; hasTarget = false; evs.erase (evs.begin()); continue; }
            const double span = (double) (e.f - prevF);
            const double x = span > 0 ? (double) (t - prevF) / span : 1.0;
            if (e.type == Linear) value = prevV + (e.v - prevV) * x;
            else value = (prevV > 0 && e.v > 0) || (prevV < 0 && e.v < 0) ? prevV * std::pow (e.v / prevV, x) : prevV;
            hasTarget = false;
            return value;
        }
        if (hasTarget && t >= curTarget.f)
            value = curTarget.v + (value - curTarget.v) * std::exp (-1.0 / curTarget.tau);
        return value;
    }
};

/** Cambio suave de un parámetro (como ramp() de effects.ts): al inicio de la línea de tiempo (frame 0) se fija
    directamente, para que un render empiece con el valor elegido en vez de deslizarse desde el valor inicial. */
inline void rampP (Param& p, int64 f, double v, double tauFrames) { if (f <= 0) p.setNow (v); else { p.cancel (f); p.targetAt (f, v, tauFrames); } }

//==============================================================================
// Biquad con las fórmulas de la especificación de Web Audio (BiquadFilterNode)
struct Biquad
{
    enum Kind { Lowpass, Highpass, Bandpass, Lowshelf, Highshelf, Peaking, Notch, Allpass };
    Kind kind = Lowpass;
    double b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0;
    double z1[2] {}, z2[2] {};
    double lf = -1, lq = -1, lg = -1; int lk = -1;

    void reset() { z1[0] = z1[1] = z2[0] = z2[1] = 0; }
    void update (double sr, double freq, double Q, double gainDb)
    {
        if (freq == lf && Q == lq && gainDb == lg && (int) kind == lk) return;
        lf = freq; lq = Q; lg = gainDb; lk = (int) kind;
        const double nyq = sr * 0.5;
        const double f = jlimit (0.0, 1.0, freq / nyq);
        const double A = std::pow (10.0, gainDb / 40.0);
        const double w0 = MathConstants<double>::pi * f;
        double B0 = 1, B1 = 0, B2 = 0, A0 = 1, A1 = 0, A2 = 0;
        if (f <= 0 || f >= 1)
        {
            // casos límite de la especificación
            switch (kind)
            {
                case Lowpass:   if (f >= 1) { B0 = 1; } else { B0 = 0; } break;
                case Highpass:  if (f >= 1) { B0 = 0; } else { B0 = 1; } break;
                case Lowshelf:  B0 = f >= 1 ? A * A : 1; break;
                case Highshelf: B0 = f >= 1 ? 1 : A * A; break;
                case Bandpass:  B0 = 0; break;
                case Notch:     B0 = 1; break;
                case Peaking:   B0 = 1; break;
                case Allpass:   B0 = 1; break;
            }
        }
        else
        {
            const double cw = std::cos (w0), sw = std::sin (w0);
            const double aQ = sw / (2.0 * std::max (1e-6, Q));               // Q lineal
            const double aQdB = sw / (2.0 * std::pow (10.0, Q / 20.0));      // lowpass/highpass: Q en dB
            const double aS = sw / 2.0 * std::sqrt (2.0);                     // estantes con S = 1
            switch (kind)
            {
                case Lowpass:  B0 = (1 - cw) / 2; B1 = 1 - cw; B2 = (1 - cw) / 2; A0 = 1 + aQdB; A1 = -2 * cw; A2 = 1 - aQdB; break;
                case Highpass: B0 = (1 + cw) / 2; B1 = -(1 + cw); B2 = (1 + cw) / 2; A0 = 1 + aQdB; A1 = -2 * cw; A2 = 1 - aQdB; break;
                case Bandpass: B0 = aQ; B1 = 0; B2 = -aQ; A0 = 1 + aQ; A1 = -2 * cw; A2 = 1 - aQ; break;
                case Notch:    B0 = 1; B1 = -2 * cw; B2 = 1; A0 = 1 + aQ; A1 = -2 * cw; A2 = 1 - aQ; break;
                case Allpass:  B0 = 1 - aQ; B1 = -2 * cw; B2 = 1 + aQ; A0 = 1 + aQ; A1 = -2 * cw; A2 = 1 - aQ; break;
                case Peaking:  B0 = 1 + aQ * A; B1 = -2 * cw; B2 = 1 - aQ * A; A0 = 1 + aQ / A; A1 = -2 * cw; A2 = 1 - aQ / A; break;
                case Lowshelf:
                {
                    const double s = 2 * std::sqrt (A) * aS;
                    B0 = A * ((A + 1) - (A - 1) * cw + s); B1 = 2 * A * ((A - 1) - (A + 1) * cw); B2 = A * ((A + 1) - (A - 1) * cw - s);
                    A0 = (A + 1) + (A - 1) * cw + s; A1 = -2 * ((A - 1) + (A + 1) * cw); A2 = (A + 1) + (A - 1) * cw - s; break;
                }
                case Highshelf:
                {
                    const double s = 2 * std::sqrt (A) * aS;
                    B0 = A * ((A + 1) + (A - 1) * cw + s); B1 = -2 * A * ((A - 1) + (A + 1) * cw); B2 = A * ((A + 1) + (A - 1) * cw - s);
                    A0 = (A + 1) - (A - 1) * cw + s; A1 = 2 * ((A - 1) - (A + 1) * cw); A2 = (A + 1) - (A - 1) * cw - s; break;
                }
            }
        }
        b0 = B0 / A0; b1 = B1 / A0; b2 = B2 / A0; a1 = A1 / A0; a2 = A2 / A0;
    }
    inline float process (int c, float x)
    {
        // forma directa II transpuesta
        const double y = b0 * x + z1[c];
        z1[c] = b1 * x - a1 * y + z2[c];
        z2[c] = b2 * x - a2 * y;
        return (float) y;
    }
};

/** StereoPannerNode (potencia constante). `stereo`: si la entrada tiene dos canales. */
inline void pan (float& l, float& r, double p, bool stereo)
{
    p = jlimit (-1.0, 1.0, p);
    const double hp = MathConstants<double>::halfPi;
    if (! stereo)
    {
        const double x = (p + 1) / 2, m = l;
        l = (float) (m * std::cos (x * hp)); r = (float) (m * std::sin (x * hp));
        return;
    }
    if (p <= 0) { const double x = p + 1; const double L = l + r * std::cos (x * hp); const double R = r * std::sin (x * hp); l = (float) L; r = (float) R; }
    else        { const double x = p;     const double L = l * std::cos (x * hp); const double R = r + l * std::sin (x * hp); l = (float) L; r = (float) R; }
}

//==============================================================================
struct SampleData
{
    AudioBuffer<float> buf; double sr = 44100;
    int frames() const { return buf.getNumSamples(); }
    int chans() const { return buf.getNumChannels(); }
    /** Lectura con interpolación lineal (como AudioBufferSourceNode). */
    inline float at (int c, double pos, bool reverse) const
    {
        const int n = frames();
        if (n <= 0) return 0;
        c = jmin (c, chans() - 1);
        if (reverse) pos = (double) (n - 1) - pos;
        if (pos < 0 || pos > n - 1) return 0;
        const int i = (int) pos; const double fr = pos - i;
        const float* d = buf.getReadPointer (c);
        const float a = d[i], b = i + 1 < n ? d[i + 1] : 0.0f;
        return (float) (a + (b - a) * fr);
    }
};
using SampleRef = std::shared_ptr<const SampleData>;

// Zona de un instrumento multisample (formato propio; los SF2/SFZ se convierten a esto al importarlos)
struct Zone
{
    SampleRef smp; String sid;
    int lokey = 0, hikey = 127, lovel = 0, hivel = 127, root = 60;
    double tune = 0;          // cents
    double gain = 1;          // lineal
    double pan = 0;
    int64 loopStart = -1, loopEnd = -1; // en frames del sample; -1 = sin bucle
    bool loopSustainOnly = false;       // loop_sustain: sale del bucle al soltar
    double a = 0.002, h = 0, d = 0.0, s = 1, r = 0.25; // envolvente de amplitud
    double offset = 0;        // frames
    int group = 0, offBy = 0; // grupos de corte (p. ej. hi-hat abierto/cerrado)
    bool oneShot = false;
    double keyTrack = 100;    // cents por semitono
    double cutoff = 0, reso = 0; // filtro paso bajo por voz (Hz, Q en dB como BiquadFilterNode); 0 = sin filtro
    double fegDepth = 0, fegDelay = 0, fegA = 0, fegH = 0, fegD = 0, fegS = 1, fegR = 0.25; // envolvente del filtro (cents)
    double cutVel = 0;        // cents de cutoff entre velocity 0 y la máxima
    double cutKey = 0, fegVel = 0; // cents de cutoff por tecla; cents de envolvente × velocity
    int seqLength = 0, seqPosition = 1; // alternancia (round robin)
};
struct Instrument { String id; std::vector<Zone> zones; double vel2gain = 1; };
using InstrumentRef = std::shared_ptr<const Instrument>;

//==============================================================================
// Modelo sincronizado desde la interfaz
struct OscM { int wave = 3; double level = 1, coarse = 0, fine = 0; }; // 0 sine 1 tri 2 square 3 saw
struct ChannelM
{
    String id, kind; int mixer = 0;
    double vol = 0.78, pan = 0, bendRange = 2, bend = 0; bool mute = false;
    // sampler
    String sampleId; int root = 60; double attack = 0, release = 0.05, startOffset = 0, pitch = 0; bool reverse = false, cut = false;
    // synth
    OscM osc[3]; double sa = 0.005, sd = 0.25, ss = 0.6, sr = 0.25, cutoff = 4000, reso = 1, filterEnv = 0.3, glide = 0;
    // multisample
    String instrumentId;
    // plugin
    int inst = -1;
};
struct FxM { String key, type; bool enabled = true; double mix = 1; std::map<String, double> params; int inst = -1; };
struct StripM { int id = 0; double vol = 0.8, pan = 0, gain = 1; bool muted = false; std::vector<int> routes; std::vector<FxM> fx; };
struct ModelM { std::vector<ChannelM> channels; std::vector<StripM> mixer; double masterVol = 0.8; std::vector<String> automated; double bpm = 120; };

//==============================================================================
// Acceso a los plugins del host (instancias creadas con el comando "create")
struct PluginAccess
{
    std::function<AudioPluginInstance* (int inst, CriticalSection*& lock)> find;
};

//==============================================================================
// Efectos
struct Fx
{
    String key, type;
    Param mix { 1 }; Param dry { 0 };
    std::map<String, double> params;
    double sr = 44100;
    bool offline = false; // render offline: los recursos que se cargan en segundo plano se esperan
    virtual ~Fx() = default;
    virtual void prepare (double s, int maxBlock) { sr = s; juce::ignoreUnused (maxBlock); }
    virtual void setParam (const String& k, double v, int64 f) { params[k] = v; juce::ignoreUnused (f); }
    virtual void setTempo (double) {}
    virtual int latency() const { return 0; }
    /** Procesa in-place el bloque estéreo [l, r] que empieza en el frame `t0`. La mezcla dry/wet la hace process(). */
    virtual void wetBlock (float* l, float* r, int n, int64 t0) = 0;
    double tau (double sec) const { return sec * sr; }

    std::vector<float> wl, wr;
    void process (float* l, float* r, int n, int64 t0)
    {
        if ((int) wl.size() < n) { wl.resize ((size_t) n); wr.resize ((size_t) n); }
        std::memcpy (wl.data(), l, (size_t) n * 4); std::memcpy (wr.data(), r, (size_t) n * 4);
        wetBlock (wl.data(), wr.data(), n, t0);
        for (int i = 0; i < n; ++i)
        {
            const double m = mix.tick (t0 + i), d = dry.tick (t0 + i);
            l[i] = (float) (l[i] * d + wl[(size_t) i] * m);
            r[i] = (float) (r[i] * d + wr[(size_t) i] * m);
        }
    }
};

struct EqFx : Fx
{
    Biquad lo, mi, hi; Param lg { 0 }, lf { 350 }, mg { 0 }, mf { 350 }, mq { 1 }, hg { 0 }, hf { 350 };
    EqFx() { lo.kind = Biquad::Lowshelf; mi.kind = Biquad::Peaking; hi.kind = Biquad::Highshelf; } // valores por defecto de BiquadFilterNode: 350 Hz, Q 1, 0 dB
    void setParam (const String& k, double v, int64 f) override
    {
        params[k] = v;
        Param* p = k == "lowGain" ? &lg : k == "lowFreq" ? &lf : k == "midGain" ? &mg : k == "midFreq" ? &mf : k == "midQ" ? &mq : k == "highGain" ? &hg : k == "highFreq" ? &hf : nullptr;
        if (p) rampP (*p, f, v, tau (0.012));
    }
    void wetBlock (float* l, float* r, int n, int64 t0) override
    {
        for (int i = 0; i < n; ++i)
        {
            const int64 t = t0 + i;
            const double a = lg.tick (t), b = lf.tick (t), c = mg.tick (t), d = mf.tick (t), e = mq.tick (t), g = hg.tick (t), h = hf.tick (t);
            if ((i & 15) == 0) { lo.update (sr, b, 1, a); mi.update (sr, d, e, c); hi.update (sr, h, 1, g); }
            for (int ch = 0; ch < 2; ++ch)
            {
                float* x = ch ? r : l;
                x[i] = hi.process (ch, mi.process (ch, lo.process (ch, x[i])));
            }
        }
    }
};

/** Mismo impulso que makeImpulse() de effects.ts (generador congruencial: resultado idéntico). */
inline AudioBuffer<float> makeImpulse (double sr, double decay, double size)
{
    const int len = jmax (1, (int) std::floor (sr * jmin (8.0, decay)));
    AudioBuffer<float> b (2, len);
    const double density = 0.3 + size * 0.7;
    for (int c = 0; c < 2; ++c)
    {
        float* d = b.getWritePointer (c);
        double seed = 1234 + c * 999;
        for (int i = 0; i < len; ++i)
        {
            seed = std::fmod (seed * 16807.0, 2147483647.0);
            const double rr = (seed / 2147483647.0) * 2 - 1;
            const double t = i / sr;
            const double env = std::exp ((-6.9 * t) / decay);
            const double early = t < 0.08 * size ? (std::abs (rr) > 1 - density * 0.3 ? 1 : 0.1) : 1;
            d[i] = (float) (rr * env * early);
        }
        for (int i = 0; i < jmin (64, len); ++i) d[i] *= (float) i / 64.0f;
    }
    // ConvolverNode normaliza el impulso (normalize = true por defecto)
    double power = 0;
    for (int c = 0; c < 2; ++c) { auto* d = b.getReadPointer (c); for (int i = 0; i < len; ++i) power += (double) d[i] * d[i]; }
    power = std::sqrt (power / (2.0 * len));
    if (! std::isfinite (power) || power < 0.000125) power = 0.000125;
    const double scale = (1.0 / power) * 0.00125 * (44100.0 / sr);
    b.applyGain ((float) scale);
    return b;
}

struct ReverbFx : Fx
{
    dsp::Convolution conv; Biquad damp; Param pre { 0 }, dampF { 350 };
    std::vector<float> dl, dr; int dw = 0; int maxBlock = 512;
    double decay = 2.2, size = 0.7; bool dirty = true;
    ReverbFx() { damp.kind = Biquad::Lowpass; }
    void prepare (double s, int mb) override
    {
        sr = s; maxBlock = mb;
        conv.prepare ({ s, (uint32) jmax (mb, 32), 2 });
        dl.assign ((size_t) (s * 1.05) + 8, 0); dr.assign (dl.size(), 0);
        dirty = true;
    }
    void setParam (const String& k, double v, int64 f) override
    {
        params[k] = v;
        if (k == "predelay") { rampP (pre, f, v, tau (0.012)); }
        else if (k == "damp") { rampP (dampF, f, v, tau (0.012)); }
        else if (k == "decay" && v != decay) { decay = v; dirty = true; }
        else if (k == "size" && v != size) { size = v; dirty = true; }
    }
    void wetBlock (float* l, float* r, int n, int64 t0) override
    {
        if (dirty)
        {
            dirty = false;
            auto ir = makeImpulse (sr, decay, size);
            const int want = ir.getNumSamples();
            conv.loadImpulseResponse (std::move (ir), sr, dsp::Convolution::Stereo::yes, dsp::Convolution::Trim::no, dsp::Convolution::Normalise::no);
            if (offline)
            {
                // JUCE prepara el impulso en otro hilo; offline se espera a que esté activo (resultado exacto y repetible)
                AudioBuffer<float> z (2, 1); z.clear();
                for (int k = 0; k < 4000 && conv.getCurrentIRSize() != want; ++k)
                {
                    Thread::sleep (1);
                    dsp::AudioBlock<float> zb (z); conv.process (dsp::ProcessContextReplacing<float> (zb));
                }
                conv.reset();
            }
        }
        const int L = (int) dl.size();
        for (int i = 0; i < n; ++i)
        {
            dl[(size_t) dw] = l[i]; dr[(size_t) dw] = r[i];
            const double dsec = pre.tick (t0 + i) * sr;
            double rp = dw - dsec; while (rp < 0) rp += L;
            const int a = (int) rp; const double fr = rp - a; const int b = (a + 1) % L;
            l[i] = (float) (dl[(size_t) a] + (dl[(size_t) b] - dl[(size_t) a]) * fr);
            r[i] = (float) (dr[(size_t) a] + (dr[(size_t) b] - dr[(size_t) a]) * fr);
            dw = (dw + 1) % L;
        }
        float* chans[2] = { l, r };
        dsp::AudioBlock<float> blk (chans, 2, (size_t) n);
        conv.process (dsp::ProcessContextReplacing<float> (blk));
        for (int i = 0; i < n; ++i)
        {
            if ((i & 15) == 0) damp.update (sr, dampF.tick (t0 + i), 1, 0); else dampF.tick (t0 + i);
            l[i] = damp.process (0, l[i]); r[i] = damp.process (1, r[i]);
        }
    }
};

struct DelayFx : Fx
{
    static constexpr double divs[8] = { 1.0 / 8, 1.0 / 4, 1.0 / 3, 1.0 / 2, 3.0 / 4, 1, 2, 4 };
    std::vector<float> bl, br; int w = 0; Biquad tl, tr;
    Param dt { 0 }, selfG { 0 }, crossG { 0 }, inR { 1 }, tone { 350 };
    double bpm = 120; double fbL = 0, fbR = 0; // salida filtrada del paso anterior
    DelayFx() { tl.kind = tr.kind = Biquad::Lowpass; params["time"] = 3; params["feedback"] = 0.4; params["pingpong"] = 1; }
    void prepare (double s, int mb) override { Fx::prepare (s, mb); bl.assign ((size_t) (s * 5.1) + 8, 0); br.assign (bl.size(), 0); }
    void applyRouting (int64 f)
    {
        const double fb = params.count ("feedback") ? params["feedback"] : 0.4; const bool pp = (params.count ("pingpong") ? params["pingpong"] : 1) >= 0.5;
        rampP (selfG, f, pp ? 0 : fb, tau (0.012));
        rampP (crossG, f, pp ? fb : 0, tau (0.012));
        rampP (inR, f, pp ? 0 : 1, tau (0.012));
    }
    void applyTime (int64 f)
    {
        const int idx = jlimit (0, 7, (int) std::round (params.count ("time") ? params["time"] : 3));
        const double sec = jmin (4.9, (60.0 / bpm) * divs[idx]);
        rampP (dt, f, sec, tau (0.012));
    }
    void setTempo (double b) override { bpm = b; applyTime (0); }
    void setParam (const String& k, double v, int64 f) override
    {
        params[k] = v;
        if (k == "time") applyTime (f);
        else if (k == "feedback" || k == "pingpong") applyRouting (f);
        else if (k == "tone") { rampP (tone, f, v, tau (0.012)); }
    }
    void wetBlock (float* l, float* r, int n, int64 t0) override
    {
        const int L = (int) bl.size();
        for (int i = 0; i < n; ++i)
        {
            const int64 t = t0 + i;
            const double d = jmax (1.0, dt.tick (t) * sr), sg = selfG.tick (t), cg = crossG.tick (t), ir = inR.tick (t);
            if ((i & 15) == 0) { const double f = tone.tick (t); tl.update (sr, f, 1, 0); tr.update (sr, f, 1, 0); } else tone.tick (t);
            // entradas de las líneas: señal + realimentaciones filtradas (como en el grafo de effects.ts)
            const double mono = 0.5 * ((double) l[i] + r[i]); juce::ignoreUnused (mono);
            const double inL = l[i] + fbL * sg + fbR * cg;
            const double inRr = r[i] * ir + fbR * sg + fbL * cg;
            bl[(size_t) w] = (float) inL; br[(size_t) w] = (float) inRr;
            double rp = w - d; while (rp < 0) rp += L;
            const int a = (int) rp; const double fr = rp - a; const int b = (a + 1) % L;
            const double oL = bl[(size_t) a] + (bl[(size_t) b] - bl[(size_t) a]) * fr;
            const double oR = br[(size_t) a] + (br[(size_t) b] - br[(size_t) a]) * fr;
            fbL = tl.process (0, (float) oL); fbR = tr.process (0, (float) oR);
            l[i] = (float) oL; r[i] = (float) oR;
            w = (w + 1) % L;
        }
    }
};

struct CompressorFx : Fx
{
    // Port del núcleo del compresor de Chromium (DynamicsCompressorKernel, licencia BSD, ver LICENSES.md):
    // detector con curva de rodilla exponencial, envolvente de release adaptativa, pre-retardo de 6 ms y
    // ganancia de compensación automática. Así la exportación nativa coincide con la versión web.
    Param thr { -24 }, ratio { 12 }, att { 0.003 }, rel { 0.25 }, knee { 30 }, makeup { 1 };
    std::atomic<float> reductionDb { 0 };
    static constexpr int kMaxPre = 1024, kMask = kMaxPre - 1, kDiv = 32;
    float pre[2][kMaxPre] {};
    int rd = 0, wr = 256, lastPre = 256, divPos = 0;
    float detectorAverage = 0, compressorGain = 1, maxAttackDiffDb = -1, meteringGain = 1;
    // curva estática
    float cThr = NAN, cKnee = NAN, cRatio = NAN, linThr = 0, kneeThrDb = 0, kneeThr = 0, yKneeThrDb = 0, slope = 0, kk = 0;
    // valores de la división actual
    float envRate = 1, scaledDesired = 1, masterGain = 1, satReleaseFrames = 1, mk = 1;

    void setParam (const String& k, double v, int64 f) override
    {
        params[k] = v;
        Param* p = k == "threshold" ? &thr : k == "ratio" ? &ratio : k == "attack" ? &att : k == "release" ? &rel : k == "knee" ? &knee : nullptr;
        if (p) rampP (*p, f, v, tau (0.012));
        else if (k == "makeup") { rampP (makeup, f, Decibels::decibelsToGain (v), tau (0.012)); }
    }
    static float db2lin (float d) { return std::pow (10.0f, 0.05f * d); }
    static float lin2db (float l) { return 20.0f * std::log10 (l); }
    float kneeCurve (float x, float k) const { return x < linThr ? x : linThr + (1 - std::exp (-k * (x - linThr))) / k; }
    float saturate (float x, float k) const
    {
        if (x < kneeThr) return kneeCurve (x, k);
        return db2lin (yKneeThrDb + slope * (lin2db (x) - kneeThrDb));
    }
    float slopeAt (float x, float k) const
    {
        if (x < linThr) return 1;
        const float x2 = x * 1.001f;
        const float xDb = lin2db (x), x2Db = lin2db (x2), yDb = lin2db (kneeCurve (x, k)), y2Db = lin2db (kneeCurve (x2, k));
        return (y2Db - yDb) / (x2Db - xDb);
    }
    float kAtSlope (float desired) const
    {
        const float x = db2lin (cThr + cKnee);
        float mn = 0.1f, mx = 10000, k = 5;
        for (int i = 0; i < 15; ++i) { if (slopeAt (x, k) < desired) mx = k; else mn = k; k = std::sqrt (mn * mx); }
        return k;
    }
    float updateCurve (float t, float kn, float r)
    {
        if (t != cThr || kn != cKnee || r != cRatio)
        {
            cThr = t; linThr = db2lin (t); cKnee = kn; cRatio = r; slope = 1 / r;
            const float k = kAtSlope (1 / r);
            kneeThrDb = t + kn; kneeThr = db2lin (kneeThrDb); yKneeThrDb = lin2db (kneeCurve (kneeThr, k)); kk = k;
        }
        return kk;
    }
    void beginDivision (int64 t)
    {
        // parámetros k-rate (Web Audio: un valor por bloque)
        const float T = jlimit (-100.0f, 0.0f, (float) thr.tick (t)), K = jlimit (0.0f, 40.0f, (float) knee.tick (t)), R = jlimit (1.0f, 20.0f, (float) ratio.tick (t));
        const float A = jlimit (0.0f, 1.0f, (float) att.tick (t)), Rl = jlimit (0.0f, 1.0f, (float) rel.tick (t));
        mk = (float) makeup.tick (t);
        const float k = updateCurve (T, K, R);
        const float fullRangeGain = saturate (1, k);
        masterGain = std::pow (1 / fullRangeGain, 0.6f);
        const float attackFrames = jmax (0.001f, A) * (float) sr, releaseFrames = (float) sr * Rl;
        satReleaseFrames = 0.0025f * (float) sr;
        const float y1 = releaseFrames * 0.09f, y2 = releaseFrames * 0.16f, y3 = releaseFrames * 0.42f, y4 = releaseFrames * 0.98f;
        const float kA = 0.9999999999999998f * y1 + 1.8432219684323923e-16f * y2 - 1.9373394351676423e-16f * y3 + 8.824516011816245e-18f * y4;
        const float kB = -1.5788320352845888f * y1 + 2.3305837032074286f * y2 - 0.9141194204840429f * y3 + 0.1623677525612032f * y4;
        const float kC = 0.5334142869106424f * y1 - 1.272736789213631f * y2 + 0.9258856042207512f * y3 - 0.18656310191776226f * y4;
        const float kD = 0.08783463138207234f * y1 - 0.1694162967925622f * y2 + 0.08588057951595272f * y3 - 0.00429891410546283f * y4;
        const float kE = -0.042416883008123074f * y1 + 0.1115693827987602f * y2 - 0.09764676325265872f * y3 + 0.028494263462021576f * y4;
        // pre-retardo de 6 ms
        const int pf = jmin (kMaxPre - 1, (int) (0.006 * sr));
        if (pf != lastPre) { lastPre = pf; std::memset (pre, 0, sizeof (pre)); rd = 0; wr = pf; }
        if (! std::isfinite (detectorAverage)) detectorAverage = 1;
        const float desired = detectorAverage;
        scaledDesired = std::asin (desired) / MathConstants<float>::halfPi;
        const bool releasing = scaledDesired > compressorGain;
        float diffDb = lin2db (compressorGain / scaledDesired);
        if (releasing)
        {
            maxAttackDiffDb = -1;
            if (! std::isfinite (diffDb)) diffDb = -1;
            float x = jlimit (-12.0f, 0.0f, diffDb); x = 0.25f * (x + 12);
            const float x2 = x * x, x3 = x2 * x, x4 = x2 * x2;
            const float rf = kA + kB * x + kC * x2 + kD * x3 + kE * x4;
            envRate = db2lin (5.0f / rf);
        }
        else
        {
            if (! std::isfinite (diffDb)) diffDb = 1;
            if (maxAttackDiffDb == -1 || maxAttackDiffDb < diffDb) maxAttackDiffDb = diffDb;
            const float eff = jmax (0.5f, maxAttackDiffDb);
            envRate = 1 - std::pow (0.25f / eff, 1 / attackFrames);
        }
    }
    void wetBlock (float* l, float* r, int n, int64 t0) override
    {
        for (int i = 0; i < n; ++i)
        {
            if (divPos == 0) beginDivision (t0 + i);
            divPos = (divPos + 1) % kDiv;
            pre[0][wr] = l[i]; pre[1][wr] = r[i];
            const float in = jmax (std::abs (l[i]), std::abs (r[i]));
            const float shaped = saturate (in, kk);
            const float attenuation = in <= 0.0001f ? 1 : shaped / in;
            float attDb = jmax (2.0f, -lin2db (attenuation));
            const float satReleaseRate = db2lin (attDb / satReleaseFrames) - 1;
            const float rate = attenuation > detectorAverage ? satReleaseRate : 1;
            detectorAverage += (attenuation - detectorAverage) * rate;
            detectorAverage = jmin (1.0f, detectorAverage);
            if (! std::isfinite (detectorAverage)) detectorAverage = 1;
            if (envRate < 1) compressorGain += (scaledDesired - compressorGain) * envRate;
            else { compressorGain *= envRate; compressorGain = jmin (1.0f, compressorGain); }
            const float post = std::sin (MathConstants<float>::halfPi * compressorGain);
            const float g = masterGain * post * mk;
            const float dbReal = 20 * std::log10 (jmax (1e-9f, post));
            if (dbReal < meteringGain) meteringGain = dbReal; else meteringGain += (dbReal - meteringGain) * (1 - std::exp (-1.0f / ((float) sr * 0.325f)));
            l[i] = pre[0][rd] * g; r[i] = pre[1][rd] * g;
            rd = (rd + 1) & kMask; wr = (wr + 1) & kMask;
        }
        reductionDb = meteringGain;
    }
};

struct DistortionFx : Fx
{
    std::vector<float> curve; double drive = 0.4; int mode = 0;
    Biquad tone; Param toneF { 350 }, out { 1 };
    std::unique_ptr<dsp::Oversampling<float>> os; int maxBlock = 512;
    DistortionFx() { tone.kind = Biquad::Lowpass; build(); }
    void build()
    {
        const int N = 2048; curve.resize (N);
        const double k = 1 + drive * 40;
        for (int i = 0; i < N; ++i)
        {
            const double x = (double) i / (N - 1) * 2 - 1;
            if (mode == 1) curve[(size_t) i] = (float) jlimit (-1.0, 1.0, x * k * 0.5);
            else if (mode == 2) curve[(size_t) i] = (float) std::sin (x * (1 + drive * 6) * MathConstants<double>::pi * 0.5);
            else curve[(size_t) i] = (float) (std::tanh (x * k * 0.35) / std::tanh (k * 0.35));
        }
    }
    void prepare (double s, int mb) override
    {
        Fx::prepare (s, mb); maxBlock = mb;
        os = std::make_unique<dsp::Oversampling<float>> (2, 2, dsp::Oversampling<float>::filterHalfBandPolyphaseIIR, true);
        os->initProcessing ((size_t) jmax (mb, 32));
    }
    int latency() const override { return 0; } // la latencia del sobremuestreo IIR es fraccional y pequeña
    void setParam (const String& k, double v, int64 f) override
    {
        const double old = params.count (k) ? params[k] : -1e9;
        params[k] = v;
        if (k == "drive" && v != old) { drive = v; build(); }
        else if (k == "mode" && v != old) { mode = (int) std::round (v); build(); }
        else if (k == "tone") { rampP (toneF, f, v, tau (0.012)); }
        else if (k == "output") { rampP (out, f, Decibels::decibelsToGain (v), tau (0.012)); }
    }
    inline float shape (float x) const
    {
        // WaveShaperNode: interpolación lineal sobre la curva
        const int N = (int) curve.size();
        const double v = (N - 1) / 2.0 * (x + 1.0);
        if (v <= 0) return curve.front();
        if (v >= N - 1) return curve.back();
        const int k = (int) v; const double f = v - k;
        return (float) ((1 - f) * curve[(size_t) k] + f * curve[(size_t) k + 1]);
    }
    void wetBlock (float* l, float* r, int n, int64 t0) override
    {
        float* chans[2] = { l, r };
        dsp::AudioBlock<float> blk (chans, 2, (size_t) n);
        auto up = os->processSamplesUp (blk);
        for (size_t c = 0; c < 2; ++c) { auto* d = up.getChannelPointer (c); for (size_t i = 0; i < up.getNumSamples(); ++i) d[i] = shape (d[i]); }
        os->processSamplesDown (blk);
        for (int i = 0; i < n; ++i)
        {
            const int64 t = t0 + i;
            if ((i & 15) == 0) tone.update (sr, toneF.tick (t), 1, 0); else toneF.tick (t);
            const double g = out.tick (t);
            l[i] = (float) (tone.process (0, l[i]) * g); r[i] = (float) (tone.process (1, r[i]) * g);
        }
    }
};

struct FilterFx : Fx
{
    Biquad f1, f2; Param cut { 350 }, q { 1 }, q2 { 1 };
    int mode = 0, slope = 0;
    FilterFx() { f2.kind = Biquad::Allpass; }
    void setKinds()
    {
        static const Biquad::Kind ks[4] = { Biquad::Lowpass, Biquad::Highpass, Biquad::Bandpass, Biquad::Notch };
        f1.kind = ks[jlimit (0, 3, mode)]; f2.kind = slope ? f1.kind : Biquad::Allpass;
    }
    void setParam (const String& k, double v, int64 f) override
    {
        params[k] = v;
        if (k == "mode") { mode = (int) std::round (v); setKinds(); }
        else if (k == "slope") { slope = (int) std::round (v); setKinds(); }
        else if (k == "cutoff") { rampP (cut, f, v, tau (0.012)); }
        else if (k == "q") { rampP (q, f, v, tau (0.012)); rampP (q2, f, slope ? v : 0.7, tau (0.012)); }
    }
    void wetBlock (float* l, float* r, int n, int64 t0) override
    {
        for (int i = 0; i < n; ++i)
        {
            const int64 t = t0 + i;
            const double c = cut.tick (t), a = q.tick (t), b = q2.tick (t);
            if ((i & 15) == 0) { f1.update (sr, c, a, 0); f2.update (sr, c, b, 0); }
            l[i] = f2.process (0, f1.process (0, l[i])); r[i] = f2.process (1, f1.process (1, r[i]));
        }
    }
};

/** Plugin VST3/AU como efecto, procesado dentro del motor (sin puente: latencia = la del propio plugin). */
struct PluginFx : Fx
{
    int inst = -1; PluginAccess* access = nullptr;
    AudioBuffer<float> buf; MidiBuffer midi;
    std::vector<std::pair<int, float>> pending; // cambios de parámetro (automatización)
    int lat = 0;
    int latency() const override { return lat; }
    void wetBlock (float* l, float* r, int n, int64) override
    {
        CriticalSection* lock = nullptr;
        auto* p = access ? access->find (inst, lock) : nullptr;
        if (! p) { juce::FloatVectorOperations::clear (l, n); juce::FloatVectorOperations::clear (r, n); return; }
        const ScopedLock sl (*lock);
        lat = p->getLatencySamples();
        const int ch = jmax (2, p->getTotalNumInputChannels(), p->getTotalNumOutputChannels());
        buf.setSize (ch, n, false, false, true); buf.clear();
        buf.copyFrom (0, 0, l, n); buf.copyFrom (1, 0, r, n);
        for (auto& [i, v] : pending) if (auto* prm = p->getParameters()[i]) prm->setValueNotifyingHost (v);
        pending.clear();
        midi.clear();
        if (! p->isSuspended()) p->processBlock (buf, midi);
        const int po = p->getTotalNumOutputChannels();
        if (po <= 0) return;
        std::memcpy (l, buf.getReadPointer (0), (size_t) n * 4);
        std::memcpy (r, buf.getReadPointer (jmin (1, po - 1)), (size_t) n * 4);
    }
};

inline std::unique_ptr<Fx> makeFx (const String& type)
{
    if (type == "eq") return std::make_unique<EqFx>();
    if (type == "reverb") return std::make_unique<ReverbFx>();
    if (type == "delay") return std::make_unique<DelayFx>();
    if (type == "compressor") return std::make_unique<CompressorFx>();
    if (type == "distortion") return std::make_unique<DistortionFx>();
    if (type == "filter") return std::make_unique<FilterFx>();
    if (type == "plugin") return std::make_unique<PluginFx>();
    return nullptr;
}

//==============================================================================
// Voces
struct Voice
{
    int vid = 0; String chId; int key = 0; int strip = -1; // strip >= 0: clip de audio directo a una pista
    int64 start = 0, end = INT64_MAX; bool done = false; bool stereo = false; int group = 0;
    virtual ~Voice() = default;
    /** Suma el bloque en [l, r] (frames t0..t0+n). Devuelve false cuando ya no suena. */
    virtual void render (float* l, float* r, int n, int64 t0, double sr, double bendCents) = 0;
    // pitch bend del canal en cents para cada frame del bloque: a-rate (detune de OscillatorNode) y k-rate
    // (detune de AudioBufferSourceNode: valor al inicio de cada cuanto de 128 frames), como en Web Audio
    const double* bendA = nullptr; const double* bendK = nullptr;
    virtual void stop (int64 t, double sr) = 0;
};

struct SamplerVoice : Voice
{
    SampleRef smp; bool reverse = false; double rate = 1, pos = 0; Param g { 0 }; int64 stopAt = INT64_MAX;
    void render (float* l, float* r, int n, int64 t0, double sr, double bend) override
    {
        if (! smp) { done = true; return; }
        double kb = bend, step = rate * std::pow (2.0, bend / 1200.0) * smp->sr / sr;
        const int nf = smp->frames();
        for (int i = 0; i < n; ++i)
        {
            const int64 t = t0 + i;
            if (bendK && bendK[i] != kb) { kb = bendK[i]; step = rate * std::pow (2.0, kb / 1200.0) * smp->sr / sr; }
            const double gv = g.tick (t);
            if (t < start) continue;
            if (t >= stopAt || pos >= nf) { done = true; return; }
            const float a = smp->at (0, pos, reverse) * (float) gv;
            l[i] += a; r[i] += stereo ? smp->at (1, pos, reverse) * (float) gv : a;
            pos += step;
        }
    }
    void stop (int64 t, double sr) override
    {
        if (t >= end) return;
        g.cancel (t); g.setAt (t, g.value); g.targetAt (t, 0, 0.008 * sr);
        stopAt = jmin (stopAt, t + (int64) (0.06 * sr)); end = t;
    }
};

/** Factor de normalización de las formas de onda de Web Audio: Chromium construye la tabla de banda completa
 *  (4096 puntos, 2048 parciales) y la escala para que su pico sea 1; el fenómeno de Gibbs hace que la meseta
 *  de la cuadrada y la sierra quede por debajo de 1. Se calcula una vez igual que allí. */
inline double waveNorm (int wave)
{
    static const std::array<double, 4> k = [] {
        std::array<double, 4> r { 1, 1, 1, 1 };
        const int N = 4096, P = N / 2;
        for (int w = 1; w <= 3; ++w)
        {
            std::vector<double> b ((size_t) P, 0.0);
            for (int n = 1; n < P; ++n)
            {
                const double pi = MathConstants<double>::pi;
                if (w == 2) b[(size_t) n] = (n & 1) ? 4 / (n * pi) : 0;                                       // cuadrada
                else if (w == 3) b[(size_t) n] = ((n & 1) ? 2 : -2) / (n * pi);                               // sierra
                else b[(size_t) n] = (n & 1) ? 8 / (pi * pi * n * n) * (((n - 1) / 2) % 2 ? -1 : 1) : 0;     // triangular
            }
            double mx = 0;
            for (int i = 0; i < N; ++i)
            {
                double v = 0; const double x = MathConstants<double>::twoPi * i / N;
                for (int n = 1; n < P; ++n) if (b[(size_t) n] != 0) v += b[(size_t) n] * std::sin (n * x);
                mx = jmax (mx, std::abs (v));
            }
            r[(size_t) w] = mx > 0 ? 1 / mx : 1;
        }
        return r;
    }();
    return k[(size_t) jlimit (0, 3, wave)];
}

struct SynthVoice : Voice
{
    struct O { int wave; double level, fine; double phase = 0; Param freq; };
    std::vector<O> oscs; Biquad filt; Param ff { 350 }, vca { 0 }; double q = 1; int64 stopAt = INT64_MAX;
    static inline double blep (double t, double dt)
    {
        if (t < dt) { t /= dt; return t + t - t * t - 1; }
        if (t > 1 - dt) { t = (t - 1) / dt; return t * t + t + t + 1; }
        return 0;
    }
    void render (float* l, float* r, int n, int64 t0, double sr, double bend) override
    {
        const double bendMul = std::pow (2.0, bend / 1200.0);
        for (int i = 0; i < n; ++i)
        {
            const int64 t = t0 + i;
            const double fv = ff.tick (t), gv = vca.tick (t);
            double s = 0;
            for (auto& o : oscs)
            {
                const double f = o.freq.tick (t) * std::pow (2.0, o.fine / 1200.0) * (bendA ? std::pow (2.0, bendA[i] / 1200.0) : bendMul);
                if (t < start) continue;
                const double dt = jlimit (0.0, 0.5, f / sr);
                double v;
                switch (o.wave)
                {
                    case 0: v = std::sin (o.phase * MathConstants<double>::twoPi); break;
                    // fases y normalización como las PeriodicWave de Chromium (serie de senos: 0 en la fase 0)
                    case 1: v = 1 - 4 * std::abs (std::fmod (o.phase + 0.25, 1.0) - 0.5); v *= waveNorm (1); break;
                    case 2: v = (o.phase < 0.5 ? 1 : -1); v += blep (o.phase, dt); v -= blep (std::fmod (o.phase + 0.5, 1.0), dt); v *= waveNorm (2); break;
                    default: { const double ph = std::fmod (o.phase + 0.5, 1.0); v = 2 * ph - 1; v -= blep (ph, dt); v *= waveNorm (3); break; }
                }
                s += v * o.level;
                o.phase += dt; if (o.phase >= 1) o.phase -= 1;
            }
            if (t < start) continue;
            if (t >= stopAt) { done = true; return; }
            if ((i & 7) == 0) filt.update (sr, fv, q, 0);
            const float y = filt.process (0, (float) (s * 0.35)) * (float) gv;
            l[i] += y; r[i] += y;
        }
    }
    void stop (int64 t, double sr) override
    {
        if (t >= end) return;
        vca.cancel (t); vca.setAt (t, vca.value); vca.targetAt (t, 0, 0.01 * sr);
        stopAt = jmin (stopAt, t + (int64) (0.08 * sr)); end = t;
    }
};

/** Voz de instrumento multisample: zona, bucle, envolvente AHDSR, velocity. */
struct MultiVoice : Voice
{
    // Mismo comportamiento que la voz multisample de la versión web (graph.ts): AudioBufferSourceNode con bucle,
    // GainNode con la envolvente AHDSR y, si la zona lo pide, BiquadFilterNode paso bajo.
    const Zone* z = nullptr; InstrumentRef keep; double rate = 1, pos = 0, gain = 1, panL = 1, panR = 1;
    Param env { 0 }, fenv { 0 }; int64 stopAt = INT64_MAX; int64 releasedAt = INT64_MAX; Biquad filt; double baseCut = 0, fDepth = 0;
    void begin (int64 t, double sr, int64 offT, double vel, int key)
    {
        // AHDSR con las mismas primitivas que un AudioParam
        const double a = jmax (0.001, z->a), h = z->h, d = jmax (0.001, z->d);
        env.setAt (t, 0); env.linearTo (t + (int64) (a * sr), 1);
        if (h > 0) env.setAt (t + (int64) ((a + h) * sr), 1);
        env.targetAt (t + (int64) ((a + h) * sr), z->s, d / 3 * sr);
        if (z->cutoff > 0)
        {
            baseCut = z->cutoff * std::pow (2.0, (z->cutVel * (vel - 1) + z->cutKey * key) / 1200.0);
            filt.kind = Biquad::Lowpass; filt.update (sr, baseCut, z->reso, 0);
            fDepth = z->fegDepth + z->fegVel * vel;
            if (fDepth != 0)
            {
                // igual que el parámetro detune del BiquadFilterNode en la versión web
                const double fd = jmax (0.0, z->fegDelay), fa = jmax (0.001, z->fegA), fh = z->fegH, fdd = jmax (0.001, z->fegD);
                const int64 t0 = t + (int64) (fd * sr);
                fenv.setAt (t0, 0); fenv.linearTo (t0 + (int64) (fa * sr), fDepth);
                if (fh > 0) fenv.setAt (t0 + (int64) ((fa + fh) * sr), fDepth);
                fenv.targetAt (t0 + (int64) ((fa + fh) * sr), fDepth * z->fegS, fdd / 3 * sr);
            }
        }
        if (offT != INT64_MAX) noteOff (offT, sr);
    }
    void noteOff (int64 t, double sr)
    {
        // una nota programada ya trae su final; si después se borra, se acorta o se suelta antes, se vuelve a soltar
        if (z->oneShot || t >= releasedAt) return;
        releasedAt = t;
        const double r = jmax (0.005, z->r);
        env.cancelHold (t); env.targetAt (t, 0, r / 4 * sr);
        if (fDepth != 0) { fenv.cancelHold (t); fenv.targetAt (t, 0, jmax (0.005, z->fegR) / 4 * sr); }
        stopAt = t + (int64) (r * 1.6 * sr); end = t;
    }
    void render (float* l, float* r, int n, int64 t0, double sr, double bend) override
    {
        if (! z || ! z->smp) { done = true; return; }
        const auto& s = *z->smp;
        double kb = bend, step = rate * std::pow (2.0, bend / 1200.0) * s.sr / sr;
        const bool loop = z->loopEnd > z->loopStart && z->loopStart >= 0;
        const bool f = z->cutoff > 0, fe = f && fDepth != 0;
        for (int i = 0; i < n; ++i)
        {
            const int64 t = t0 + i;
            if (bendK && bendK[i] != kb) { kb = bendK[i]; step = rate * std::pow (2.0, kb / 1200.0) * s.sr / sr; }
            const double e = env.tick (t);
            const double fc = fe ? fenv.tick (t) : 0;
            if (t < start) continue;
            if (t >= stopAt || pos >= s.frames()) { done = true; return; }
            if (fe) filt.update (sr, jmin (sr * 0.5, baseCut * std::pow (2.0, fc / 1200.0)), z->reso, 0);
            float a = s.at (0, pos, false), b = s.chans() > 1 ? s.at (1, pos, false) : a;
            if (f) { a = filt.process (0, a); b = s.chans() > 1 ? filt.process (1, b) : a; }
            const double g = e * gain;
            l[i] += (float) (a * g * panL); r[i] += (float) (b * g * panR);
            pos += step;
            // el bucle se mantiene también durante el release (igual que la versión web)
            if (loop && pos >= (double) z->loopEnd) pos -= (double) (z->loopEnd - z->loopStart);
        }
    }
    void stop (int64 t, double sr) override { if (z && z->oneShot) choke (t, sr); else noteOff (t, sr); }
    /** Corte rápido (grupos off_by / exclusiveClass). */
    void choke (int64 t, double sr) { releasedAt = jmin (releasedAt, t); env.cancelHold (t); env.targetAt (t, 0, 0.01 * sr); stopAt = jmin (stopAt, t + (int64) (0.08 * sr)); end = t; }
};

struct ClickVoice : Voice
{
    double freq = 1000, phase = 0; Param g { 0 };
    void render (float* l, float* r, int n, int64 t0, double sr, double) override
    {
        for (int i = 0; i < n; ++i)
        {
            const int64 t = t0 + i; const double gv = g.tick (t);
            if (t < start) continue;
            if (t >= end) { done = true; return; }
            const float y = (float) (std::sin (phase * MathConstants<double>::twoPi) * gv);
            phase += freq / sr; if (phase >= 1) phase -= 1;
            l[i] += y; r[i] += y;
        }
    }
    void stop (int64, double) override {}
};

//==============================================================================
struct ChannelS
{
    ChannelM m; Param vol { 0 }, pan { 0 }, bend { 0 };
    double lastProjBend = 0; double lastFreq = 0; // glide
    double bendN = 0; double bendNorm() const { return bendN; }
    std::vector<float> l, r; bool stereo = false;
    std::vector<double> bendA, bendK; double bendQ = 0; // bend por frame del bloque (ver Voice::bendA/bendK)
    InstrumentRef instrument; SampleRef sample; int seqCounter = 0;
    // plugin instrumento
    MidiBuffer midi; std::vector<std::pair<int, float>> pendingParams; AudioBuffer<float> pbuf;
};

struct StripS
{
    StripM m; Param gain { 1 }, vol { 0.8 }, pan { 0 }, mute { 1 };
    std::vector<std::unique_ptr<Fx>> fx;
    std::vector<float> l, r;           // suma de entrada directa (canales, clips, monitorización)
    std::vector<float> bl, br;         // suma de otras pistas (ya compensada)
    // PDC: retardo de la entrada directa y de cada envío, en frames
    int inDelay = 0, outLatency = 0; std::map<int, int> edgeDelay;
    std::vector<float> dlL, dlR; int dlW = 0;                       // línea para inDelay
    std::map<int, std::pair<std::vector<float>, std::vector<float>>> edgeLines; std::map<int, int> edgeW;
    std::atomic<float> peakL { 0 }, peakR { 0 }; std::atomic<bool> clip { false };
    int ownLatency() const { int s = 0; for (auto& f : fx) if (f) s += f->latency(); return s; }
};

//==============================================================================
struct Event
{
    enum Kind { Note, Off, Sample, ParamEv, Bend, Click, StopAll, Tempo, PluginParam } kind = Note;
    double t = 0; String ch, target; int key = 0, vid = 0, mixer = 0, index = 0; double vel = 0, dur = -1, off = 0, gain = 1, rate = 1, v = 0; bool ramp = false;
    double cutoff = -1; String sid; bool accent = false;
    double ts = 0; // reloj de pared (ms desde 1970) en que la interfaz envió el evento; solo notas en vivo, para medir latencia
};
/** Milisegundos de reloj de pared con resolución de microsegundos (el mismo reloj que performance.timeOrigin + now()). */
inline double wallMs() { return std::chrono::duration<double, std::milli> (std::chrono::system_clock::now().time_since_epoch()).count(); }

class Engine : public AudioIODeviceCallback
{
public:
    explicit Engine (PluginAccess* pa) : plugins (pa) { waveNorm (0); } // precalcula las tablas fuera del hilo de audio

    double sampleRate = 44100; int maxBlock = 512; bool offline = false;
    std::atomic<int64> frame { 0 };
    PluginAccess* plugins;
    // Captura de la entrada para grabar: FIFO sin bloqueos escrita en el hilo de audio y vaciada por el de mensajes.
    static constexpr int kCapFrames = 1 << 20; // ~21 s a 48 kHz de margen entre vaciados
    AbstractFifo capFifo { kCapFrames }; AudioBuffer<float> capBuf { 2, kCapFrames };
    std::atomic<bool> capturing { false }; std::atomic<int64> capFirst { -1 }; std::atomic<int> capOverflow { 0 };
    std::atomic<float> inGain { 1 }, inPeakL { 0 }, inPeakR { 0 };
    std::vector<float> inL, inR; bool haveIn = false;
    void startCapture() { capturing = false; capFifo.reset(); capOverflow = 0; capFirst = -1; capturing = true; }
    /** Vacía lo capturado (hilo de mensajes). */
    void drainCapture (std::vector<float>& L, std::vector<float>& R)
    {
        const int ready = capFifo.getNumReady(); if (ready <= 0) return;
        int s1, n1, s2, n2; capFifo.prepareToRead (ready, s1, n1, s2, n2);
        auto app = [&] (int st, int n) { if (n <= 0) return; auto* a = capBuf.getReadPointer (0, st); auto* b = capBuf.getReadPointer (1, st); L.insert (L.end(), a, a + n); R.insert (R.end(), b, b + n); };
        app (s1, n1); app (s2, n2);
        capFifo.finishedRead (n1 + n2);
    }
    std::atomic<bool> monitorInput { false }; int monitorStrip = 0;

    // ---- mensajes desde la interfaz (hilo de mensajes) ----
    void setModel (std::shared_ptr<ModelM> m) { const ScopedLock sl (modelLock); pendingModel = std::move (m); }
    void addSample (const String& id, SampleRef s) { const ScopedLock sl (modelLock); samples[id] = std::move (s); }
    void removeSample (const String& id) { const ScopedLock sl (modelLock); samples.erase (id); }
    void addInstrument (InstrumentRef in) { const ScopedLock sl (modelLock); instruments[in->id] = std::move (in); }
    void post (std::vector<Event>&& evs) { const ScopedLock sl (evLock); for (auto& e : evs) queue.push_back (std::move (e)); }
    void copyAssetsFrom (Engine& o) { const ScopedLock a (o.modelLock); const ScopedLock b (modelLock); samples = o.samples; instruments = o.instruments; }
    SampleRef sampleById (const String& id) { const ScopedLock sl (modelLock); auto it = samples.find (id); return it == samples.end() ? nullptr : it->second; }

    /** Medidores y estado para la interfaz. */
    var meters()
    {
        Array<var> arr;
        const ScopedLock sl (stripListLock);
        for (auto& [id, s] : strips)
        {
            Array<var> e; e.add (id); e.add (s->peakL.exchange (0)); e.add (s->peakR.exchange (0)); e.add ((bool) s->clip);
            float red = 0; for (auto& f : s->fx) if (auto* c = dynamic_cast<CompressorFx*> (f.get())) red = c->reductionDb;
            e.add (red);
            arr.add (var (e));
        }
        auto* o = new DynamicObject();
        o->setProperty ("frame", (int64) frame.load()); o->setProperty ("sr", sampleRate);
        { Array<var> iv; iv.add (inPeakL.exchange (0)); iv.add (inPeakR.exchange (0)); o->setProperty ("in", iv); }
        if (capturing) o->setProperty ("recFrames", capFifo.getNumReady());
        o->setProperty ("strips", arr); o->setProperty ("latency", totalLatency.load()); o->setProperty ("master", var (Array<var> { masterPeakL.exchange (0), masterPeakR.exchange (0) }));
        o->setProperty ("xruns", xruns.load()); o->setProperty ("load", cpuLoad.load());
        if (noteLatCount.load() > 0) { o->setProperty ("noteLatIpc", noteLatIpc.load()); o->setProperty ("noteLat", noteLatTotal.load()); o->setProperty ("noteLatN", noteLatCount.load()); }
        return var (o);
    }

    // ---- AudioIODeviceCallback ----
    void audioDeviceAboutToStart (AudioIODevice* d) override { outLatencyFrames.store (d->getOutputLatencyInSamples()); prepare (d->getCurrentSampleRate(), d->getCurrentBufferSizeSamples()); }
    void audioDeviceStopped() override {}
    void audioDeviceIOCallbackWithContext (const float* const* in, int numIn, float* const* out, int numOut, int n, const AudioIODeviceCallbackContext&) override
    {
        const auto t0 = Time::getHighResolutionTicks();
        haveIn = false;
        if (numIn > 0 && in != nullptr && in[0] != nullptr)
        {
            if ((int) inL.size() < n) { inL.resize ((size_t) n); inR.resize ((size_t) n); }
            const float g = inGain.load(); float pl = 0, pr = 0;
            const float* a = in[0]; const float* b = numIn > 1 && in[1] ? in[1] : in[0];
            for (int i = 0; i < n; ++i) { inL[(size_t) i] = a[i] * g; inR[(size_t) i] = b[i] * g; pl = jmax (pl, std::abs (inL[(size_t) i])); pr = jmax (pr, std::abs (inR[(size_t) i])); }
            if (pl > inPeakL.load()) inPeakL = pl;
            if (pr > inPeakR.load()) inPeakR = pr;
            haveIn = true;
            if (capturing)
            {
                if (capFirst.load() < 0) capFirst = frame.load();
                int s1, n1, s2, n2; capFifo.prepareToWrite (n, s1, n1, s2, n2);
                if (n1 + n2 < n) capOverflow = capOverflow + (n - n1 - n2);
                auto put = [&] (int st, int cnt, int off) { if (cnt <= 0) return; std::memcpy (capBuf.getWritePointer (0, st), inL.data() + off, (size_t) cnt * 4); std::memcpy (capBuf.getWritePointer (1, st), inR.data() + off, (size_t) cnt * 4); };
                put (s1, n1, 0); put (s2, n2, n1);
                capFifo.finishedWrite (n1 + n2);
            }
        }
        float* l = numOut > 0 ? out[0] : nullptr; float* r = numOut > 1 ? out[1] : nullptr;
        tmpL.resize ((size_t) jmax (n, 1)); tmpR.resize ((size_t) jmax (n, 1));
        process (tmpL.data(), tmpR.data(), n);
        for (int c = 0; c < numOut; ++c) std::memcpy (out[c], c == 0 ? tmpL.data() : c == 1 ? tmpR.data() : tmpL.data(), (size_t) n * 4);
        juce::ignoreUnused (l, r);
        const double secs = Time::highResolutionTicksToSeconds (Time::getHighResolutionTicks() - t0);
        cpuLoad = (float) (secs / (n / sampleRate));
        haveIn = false;
    }

    void prepare (double sr, int block)
    {
        const ScopedLock sl (processLock);
        sampleRate = sr; maxBlock = jmax (block, 32);
        for (auto& [id, s] : strips) for (auto& f : s->fx) if (f) f->prepare (sr, maxBlock);
        voices.clear();
    }

    /** Render principal: llamado por el dispositivo o por el render offline. */
    void process (float* outL, float* outR, int n)
    {
        const ScopedLock sl (processLock);
        FloatVectorOperations::clear (outL, n); FloatVectorOperations::clear (outR, n);
        applyPendingModel();
        const int64 t0 = frame.load();
        // trocear el bloque en los eventos para que cada uno empiece en su frame exacto (las voces ya lo hacen)
        drainEvents (t0, n);
        renderBlock (outL, outR, n, t0);
        frame = t0 + n;
    }

    std::atomic<int> totalLatency { 0 };
    std::atomic<int> xruns { 0 }; std::atomic<float> cpuLoad { 0 };
    std::atomic<float> masterPeakL { 0 }, masterPeakR { 0 };

    // stems para el render offline: pistas cuya salida (post-fader, alineada) se copia aparte
    std::vector<int> stemIds; std::vector<std::vector<float>> stemL, stemR;

private:
    CriticalSection modelLock, evLock, processLock, stripListLock;
    std::atomic<double> noteLatIpc { 0 }, noteLatTotal { 0 }; std::atomic<int> noteLatCount { 0 }; std::atomic<int> outLatencyFrames { 0 };
    std::shared_ptr<ModelM> pendingModel, model;
    std::map<String, SampleRef> samples; std::map<String, InstrumentRef> instruments;
    std::vector<Event> queue;
    std::vector<std::unique_ptr<Voice>> voices;
    std::map<String, std::unique_ptr<ChannelS>> chans;
    std::map<int, std::unique_ptr<StripS>> strips;
    std::vector<ClickVoice*> clicks; std::vector<std::unique_ptr<Voice>> clickVoices;
    Param masterVol { 0.8 };
    std::vector<float> tmpL, tmpR, mixL, mixR, stemTapL, stemTapR;
    double bpm = 120;
    std::set<String> automated;

    // Como Web Audio: la fuente empieza en el primer frame >= t y su lectura se adelanta la fracción que falta (inicio sub-muestra)
    int64 toFrame (double t, int64 now) const { if (t <= 0) return now; const auto f = (int64) std::ceil (t * sampleRate - 1e-7); return jmax (now, f); }
    double subFrac = 0; // fracción de muestra entre el instante exacto del evento y su frame
    double tau (double s) const { return s * sampleRate; }

    void applyPendingModel()
    {
        std::shared_ptr<ModelM> m;
        { const ScopedTryLock tl (modelLock); if (! tl.isLocked() || ! pendingModel) return; m = std::move (pendingModel); pendingModel = nullptr; }
        const int64 now = frame.load();
        automated.clear(); for (auto& a : m->automated) automated.insert (a);
        if (! model) masterVol.setNow (m->masterVol);
        else if (automated.count ("master.vol") == 0) masterVol.smooth (now, m->masterVol, tau (0.015));
        // canales
        std::set<String> seen;
        for (auto& c : m->channels)
        {
            seen.insert (c.id);
            auto& cs = chans[c.id];
            const bool fresh = ! cs;
            if (fresh) { cs = std::make_unique<ChannelS>(); cs->vol.setNow (c.mute ? 0 : c.vol); cs->pan.setNow (c.pan); }
            const String kv = "ch:" + c.id + ":";
            if (! fresh && ! automated.count (kv + "vol")) cs->vol.smooth (now, c.mute ? 0 : c.vol, tau (0.015));
            if (! fresh && ! automated.count (kv + "pan")) cs->pan.smooth (now, c.pan, tau (0.015));
            const double oldRange = cs->m.bendRange;
            cs->m = c;
            if (! automated.count (kv + "bend") && c.bend != cs->lastProjBend) { cs->lastProjBend = c.bend; setBend (*cs, c.bend, now, false); }
            else if (oldRange != c.bendRange) setBend (*cs, cs->bendNorm(), now, false);
            { const ScopedLock sl (modelLock); auto it = instruments.find (c.instrumentId); cs->instrument = it == instruments.end() ? nullptr : it->second;
              auto is = samples.find (c.sampleId); cs->sample = is == samples.end() ? nullptr : is->second; }
        }
        for (auto it = chans.begin(); it != chans.end();) { if (! seen.count (it->first)) it = chans.erase (it); else ++it; }
        // pistas del mixer
        std::set<int> seenS;
        for (auto& sm : m->mixer)
        {
            seenS.insert (sm.id);
            std::unique_ptr<StripS>* sp;
            { const ScopedLock sl (stripListLock); sp = &strips[sm.id]; if (! *sp) { *sp = std::make_unique<StripS>(); (*sp)->gain.setNow (sm.gain); (*sp)->vol.setNow (sm.vol); (*sp)->pan.setNow (sm.pan); (*sp)->mute.setNow (sm.muted ? 0 : 1); } }
            auto& s = **sp;
            const String kv = "mx:" + String (sm.id) + ":";
            s.gain.smooth (now, sm.gain, tau (0.015));
            if (! automated.count (kv + "vol")) s.vol.smooth (now, sm.vol, tau (0.015));
            if (! automated.count (kv + "pan")) s.pan.smooth (now, sm.pan, tau (0.015));
            s.mute.smooth (now, sm.muted ? 0 : 1, tau (0.015));
            // efectos: reutilizar por clave
            std::map<String, std::unique_ptr<Fx>> old;
            for (auto& f : s.fx) if (f) { auto k = f->key; old[k] = std::move (f); }
            s.fx.clear();
            for (size_t i = 0; i < sm.fx.size(); ++i)
            {
                auto& fm = sm.fx[i];
                if (! fm.enabled) { s.fx.push_back (nullptr); continue; }
                auto it = old.find (fm.key);
                std::unique_ptr<Fx> f;
                const bool isNew = it == old.end();
                if (! isNew) { f = std::move (it->second); old.erase (it); }
                else
                {
                    f = makeFx (fm.type);
                    if (! f) { s.fx.push_back (nullptr); continue; }
                    f->key = fm.key; f->type = fm.type; f->offline = offline; f->prepare (sampleRate, maxBlock); f->setTempo (bpm);
                    f->mix.setNow (fm.mix); f->dry.setNow (1 - fm.mix);
                }
                if (auto* pf = dynamic_cast<PluginFx*> (f.get())) { pf->inst = fm.inst; pf->access = plugins; }
                const String fk = "fx:" + String (sm.id) + ":" + String ((int) i) + ":";
                if (! automated.count (fk + "mix") && ! isNew) { f->mix.smooth (now, fm.mix, tau (0.012)); f->dry.smooth (now, 1 - fm.mix, tau (0.012)); }
                for (auto& [k, v] : fm.params)
                {
                    if (automated.count (fk + k)) continue;
                    if (isNew) f->setParam (k, v, now);
                    else if (! f->params.count (k) || f->params[k] != v) f->setParam (k, v, now);
                }
                s.fx.push_back (std::move (f));
            }
            s.m = sm;
        }
        { const ScopedLock sl (stripListLock); for (auto it = strips.begin(); it != strips.end();) { if (! seenS.count (it->first)) it = strips.erase (it); else ++it; } }
        bpm = m->bpm;
        model = m;
        updatePdc();
    }

    void updatePdc()
    {
        if (! model) return;
        std::map<int, std::vector<int>> preds;
        for (auto& sm : model->mixer) if (sm.id != 0) for (int r : sm.routes) preds[r].push_back (sm.id);
        std::map<int, int> arrive, out; std::set<int> visiting;
        std::function<int (int)> outOf = [&] (int id) -> int
        {
            if (out.count (id)) return out[id];
            if (visiting.count (id)) return 0;
            visiting.insert (id);
            int a = 0; for (int u : preds[id]) a = jmax (a, outOf (u));
            visiting.erase (id);
            auto it = strips.find (id);
            arrive[id] = a; out[id] = a + (it != strips.end() ? it->second->ownLatency() : 0);
            return out[id];
        };
        for (auto& [id, s] : strips)
        {
            const int o = outOf (id);
            s->outLatency = o; s->inDelay = arrive[id];
            s->edgeDelay.clear();
            for (int r : s->m.routes) { outOf (r); s->edgeDelay[r] = jmax (0, arrive[r] - o); }
        }
        totalLatency = strips.count (0) ? outOf (0) : 0;
    }

    void setBend (ChannelS& c, double norm, int64 f, bool ramp)
    {
        norm = jlimit (-1.0, 1.0, norm);
        const double cents = norm * c.m.bendRange * 100;
        if (ramp) c.bend.linearTo (f, cents); else { c.bend.cancel (f); c.bend.setAt (f, cents); }
        c.bendN = norm;
        if (c.m.inst >= 0) { const int v = (int) std::round (8192 + norm * (norm >= 0 ? 8191 : 8192)); c.midi.addEvent (MidiMessage::pitchWheel (1, v), (int) jmax ((int64) 0, f - frame.load())); }
    }

    void drainEvents (int64 t0, int n)
    {
        std::vector<Event> evs;
        { const ScopedTryLock tl (evLock); if (! tl.isLocked()) return; evs.swap (queue); }
        std::vector<Event> later;
        bool hold = false; // una nota en vivo para un canal que el modelo aún no tiene: se espera (y todo lo que va detrás, en orden)
        for (auto& e : evs)
        {
            if (! hold && e.ts > 0 && (e.kind == Event::Note || e.kind == Event::Bend) && ! chan (e.ch) && wallMs() - e.ts < 300) hold = true;
            if (hold) { later.push_back (std::move (e)); continue; }
            const int64 f = toFrame (e.t, t0);
            subFrac = e.t > 0 && f == (int64) std::ceil (e.t * sampleRate - 1e-7) ? jlimit (0.0, 1.0, (double) f - e.t * sampleRate) : 0.0;
            if (f >= t0 + n + (int64) (sampleRate * 2)) { later.push_back (std::move (e)); continue; } // demasiado lejos: más tarde
            handle (e, f, t0, n);
        }
        if (! later.empty()) { const ScopedLock sl (evLock); queue.insert (queue.begin(), later.begin(), later.end()); }
    }

    ChannelS* chan (const String& id) { auto it = chans.find (id); return it == chans.end() ? nullptr : it->second.get(); }

    void handle (const Event& e, int64 f, int64 t0, int n)
    {
        if (e.kind == Event::Note && e.ts > 0)
        {
            // latencia medida de una nota en vivo: desde que la interfaz la envió hasta el bloque que la empieza a sonar,
            // más el tramo hasta el altavoz (bloque + latencia de salida del dispositivo)
            const double toBlock = jmax (0.0, wallMs() - e.ts) + (double) jmax ((int64) 0, f - t0) * 1000.0 / sampleRate;
            noteLatIpc.store (toBlock);
            noteLatTotal.store (toBlock + (double) (n + outLatencyFrames.load()) * 1000.0 / sampleRate);
            noteLatCount.fetch_add (1);
        }
        const double sr = sampleRate;
        switch (e.kind)
        {
            case Event::Note:
            {
                auto* c = chan (e.ch); if (! c) return;
                const int64 offF = e.dur < 0 ? INT64_MAX : f + (int64) std::llround (e.dur * sr);
                if (c->m.kind == "plugin")
                {
                    // instrumento VST3/AU: MIDI con offset dentro del bloque (los eventos de bloques futuros esperan)
                    queueMidi (*c, f, MidiMessage::noteOn (1, e.key, (uint8) jlimit (1, 127, (int) std::round (e.vel * 127))), t0);
                    const int64 off = e.dur < 0 ? f + (int64) (0.25 * sr) : jmax (f + 1, offF);
                    queueMidi (*c, off, MidiMessage::noteOff (1, e.key), t0);
                    auto v = std::make_unique<PluginNoteVoice>(); v->vid = e.vid; v->chId = e.ch; v->key = e.key; v->start = f; v->end = off; v->owner = this;
                    voices.push_back (std::move (v));
                }
                else if (c->m.kind == "sampler") startSampler (*c, e, f, offF);
                else if (c->m.kind == "synth") startSynth (*c, e, f, e.dur < 0 ? 30.0 : e.dur);
                else if (c->m.kind == "multi") startMulti (*c, e, f, offF);
                break;
            }
            case Event::Off:
                for (auto& v : voices) if (v->vid == e.vid && ! v->done) v->stop (f, sr);
                break;
            case Event::Sample:
            {
                SampleRef s; { const ScopedLock sl (modelLock); auto it = samples.find (e.sid); if (it != samples.end()) s = it->second; }
                if (! s) return;
                auto v = std::make_unique<SamplerVoice>();
                v->vid = e.vid; v->smp = s; v->rate = e.rate; v->strip = strips.count (e.mixer) ? e.mixer : 0; v->stereo = s->chans() > 1;
                v->start = f; v->pos = jmax (0.0, e.off) * s->sr + subFrac * e.rate * s->sr / sr;
                if (v->pos >= s->frames()) return;
                const double natural = (s->frames() - v->pos) / s->sr / e.rate;
                const double d = e.dur < 0 ? natural : jmin (natural, e.dur);
                v->g.setNow (e.gain);
                if (e.dur >= 0 && e.dur < natural)
                {
                    v->g.setAt (f + (int64) (jmax (0.0, d - 0.005) * sr), e.gain); v->g.linearTo (f + (int64) (d * sr), 0);
                    v->stopAt = f + (int64) ((d + 0.01) * sr);
                }
                v->end = f + (int64) (d * sr);
                voices.push_back (std::move (v));
                break;
            }
            case Event::ParamEv: applyTarget (e.target, e.v, f, e.ramp); break;
            case Event::Bend: if (auto* c = chan (e.ch)) setBend (*c, e.v, f, e.ramp); break;
            case Event::Click:
            {
                auto v = std::make_unique<ClickVoice>(); v->freq = e.accent ? 1760 : 1175; v->start = f; v->end = f + (int64) (0.06 * sr);
                v->g.setAt (f, e.v * 0.6); v->g.expoTo (f + (int64) (0.05 * sr), 0.0001);
                clickVoices.push_back (std::move (v));
                break;
            }
            case Event::StopAll:
                for (auto& v : voices) v->stop (f, sr);
                for (auto& [id, c] : chans) if (c->m.inst >= 0) for (int ch = 1; ch <= 16; ++ch) queueMidi (*c, f, MidiMessage::allNotesOff (ch), t0);
                break;
            case Event::Tempo:
                bpm = e.v; for (auto& [id, s] : strips) for (auto& fx : s->fx) if (fx) fx->setTempo (bpm);
                break;
            case Event::PluginParam: break;
        }
        juce::ignoreUnused (n);
    }

    struct PluginNoteVoice : Voice
    {
        Engine* owner = nullptr; bool off = false;
        void render (float*, float*, int, int64 t0, double, double) override { if (t0 > end) done = true; }
        void stop (int64 t, double) override
        {
            if (off || t >= end) return;
            off = true; end = t;
            if (auto* c = owner->chan (chId)) owner->queueMidi (*c, t, MidiMessage::noteOff (1, key), owner->frame.load());
        }
    };

    struct TimedMidi { int64 f; MidiMessage m; };
    std::map<String, std::vector<TimedMidi>> futureMidi;
    void queueMidi (ChannelS& c, int64 f, const MidiMessage& m, int64) { futureMidi[c.m.id].push_back ({ f, m }); }

    void applyTarget (const String& target, double v, int64 f, bool ramp)
    {
        auto set = [&] (Param& p) { if (ramp) p.linearTo (f, v); else { p.cancel (f); p.setAt (f, v); } };
        StringArray parts; parts.addTokens (target, ":", "");
        if (target == "master.vol") { set (masterVol); return; }
        if (parts[0] == "ch")
        {
            auto* c = chan (parts[1]); if (! c) return;
            if (parts[2] == "vol") set (c->vol);
            else if (parts[2] == "pan") set (c->pan);
            else if (parts[2] == "bend") { setBend (*c, v, f, ramp); c->lastProjBend = std::nan (""); }
            return;
        }
        if (parts[0] == "mx")
        {
            auto it = strips.find (parts[1].getIntValue()); if (it == strips.end()) return;
            if (parts[2] == "vol") set (it->second->vol); else if (parts[2] == "pan") set (it->second->pan);
            return;
        }
        if (parts[0] == "fx")
        {
            auto it = strips.find (parts[1].getIntValue()); if (it == strips.end()) return;
            const int slot = parts[2].getIntValue();
            if (slot < 0 || slot >= (int) it->second->fx.size() || ! it->second->fx[(size_t) slot]) return;
            auto& fx = *it->second->fx[(size_t) slot];
            if (parts[3] == "mix") { rampP (fx.mix, f, v, tau (0.012)); rampP (fx.dry, f, 1 - v, tau (0.012)); }
            else fx.setParam (parts[3], v, f);
            return;
        }
        if (parts[0] == "pl")
        {
            // parámetro de plugin (0..1): se aplica al principio del bloque que contiene f
            const int inst = parts[1].getIntValue(); const int idx = parts[2].getIntValue();
            pluginParams.push_back ({ f, inst, idx, (float) v });
        }
    }
    struct PP { int64 f; int inst, idx; float v; };
    std::vector<PP> pluginParams;

    void startSampler (ChannelS& c, const Event& e, int64 f, int64 offF)
    {
        if (! c.sample) { const ScopedTryLock tl (modelLock); if (tl.isLocked()) { auto it = samples.find (c.m.sampleId); if (it != samples.end()) c.sample = it->second; } }
        auto s = c.sample; if (! s) return;
        const double sr = sampleRate;
        if (c.m.cut) for (auto& v : voices) if (v->chId == c.m.id && v->end > f) v->stop (f, sr);
        auto v = std::make_unique<SamplerVoice>();
        v->vid = e.vid; v->chId = c.m.id; v->key = e.key; v->smp = s; v->reverse = c.m.reverse; v->stereo = s->chans() > 1;
        v->rate = std::pow (2.0, (e.key - c.m.root + c.m.pitch) / 12.0);
        const double peak = e.vel * e.vel;
        if (c.m.attack > 0.001) { v->g.setAt (f, 0); v->g.linearTo (f + (int64) (c.m.attack * sr), peak); } else v->g.setAt (f, peak);
        v->start = f;
        v->pos = c.m.startOffset * s->frames() + subFrac * v->rate * s->sr / sr;
        const double natural = (s->frames() - v->pos) / s->sr / v->rate;
        v->end = f + (int64) (natural * sr);
        const double rel = jmax (0.005, c.m.release);
        if (offF != INT64_MAX && (double) (offF - f) / sr < natural)
        {
            const double dur = (double) (offF - f) / sr;
            const int64 ta = f + (int64) (jmax (dur, c.m.attack) * sr);
            v->g.setAt (ta, peak); v->g.targetAt (ta, 0, rel / 4 * sr);
            v->end = offF + (int64) (rel * sr); v->stopAt = v->end + (int64) (0.05 * sr);
        }
        voices.push_back (std::move (v));
    }

    void startSynth (ChannelS& c, const Event& e, int64 f, double gate)
    {
        const double sr = sampleRate;
        auto v = std::make_unique<SynthVoice>();
        v->vid = e.vid; v->chId = c.m.id; v->key = e.key; v->start = f;
        const double freq = 440.0 * std::pow (2.0, (e.key - 69) / 12.0);
        const double cutoff = e.cutoff > 0 ? e.cutoff : c.m.cutoff;
        const double envPeak = jmin (20000.0, cutoff + c.m.filterEnv * 8000);
        v->q = c.m.reso; v->filt.kind = Biquad::Lowpass;
        v->ff.setAt (f, envPeak); v->ff.targetAt (f + (int64) (c.m.sa * sr), cutoff, jmax (0.01, c.m.sd) / 3 * sr);
        const double prev = c.lastFreq;
        for (auto& o : c.m.osc)
        {
            if (o.level <= 0) continue;
            SynthVoice::O so; so.wave = o.wave; so.level = o.level; so.fine = o.fine;
            const double fo = freq * std::pow (2.0, o.coarse / 12.0);
            if (c.m.glide > 0 && prev > 0) { so.freq.setAt (f, prev * std::pow (2.0, o.coarse / 12.0)); so.freq.expoTo (f + (int64) (c.m.glide * sr), fo); }
            else so.freq.setAt (f, fo);
            so.phase = subFrac * (c.m.glide > 0 && prev > 0 ? prev * std::pow (2.0, o.coarse / 12.0) : fo) * std::pow (2.0, o.fine / 1200.0) / sr;
            v->oscs.push_back (std::move (so));
        }
        c.lastFreq = freq;
        const double peak = e.vel * e.vel;
        const double a = jmax (0.001, c.m.sa), d = jmax (0.005, c.m.sd), s = c.m.ss, r = jmax (0.01, c.m.sr);
        v->vca.setAt (f, 0); v->vca.linearTo (f + (int64) (a * sr), peak); v->vca.targetAt (f + (int64) (a * sr), peak * s, d / 3 * sr);
        const int64 offT = f + (int64) (jmax (gate, 0.005) * sr);
        v->vca.cancel (offT);
        const double levelAtOff = gate < a ? peak * (gate / a) : peak * s + (peak - peak * s) * std::exp (-(gate - a) / (d / 3));
        v->vca.setAt (offT, levelAtOff); v->vca.targetAt (offT, 0, r / 4 * sr);
        v->end = offT + (int64) (r * 1.5 * sr); v->stopAt = v->end;
        voices.push_back (std::move (v));
    }

    void startMulti (ChannelS& c, const Event& e, int64 f, int64 offF)
    {
        if (! c.instrument || c.instrument->id != c.m.instrumentId) { c.instrument = nullptr; const ScopedTryLock tl (modelLock); if (tl.isLocked()) { auto it = instruments.find (c.m.instrumentId); if (it != instruments.end()) c.instrument = it->second; } }
        auto in = c.instrument; if (! in) return;
        const int vel = jlimit (1, 127, (int) std::round (e.vel * 127));
        const double sr = sampleRate;
        const int seq = c.seqCounter++;
        for (auto& z : in->zones)
        {
            if (e.key < z.lokey || e.key > z.hikey || vel < z.lovel || vel > z.hivel || ! z.smp) continue;
            if (z.seqLength > 1 && (seq % z.seqLength) + 1 != z.seqPosition) continue;
            if (z.group != 0)
                for (auto& v : voices) if (auto* mv = dynamic_cast<MultiVoice*> (v.get())) if (mv->chId == c.m.id && ! mv->done && mv->z && mv->z->offBy != 0 && mv->z->offBy == z.group) mv->choke (f, sr);
            auto v = std::make_unique<MultiVoice>();
            v->vid = e.vid; v->chId = c.m.id; v->key = e.key; v->z = &z; v->keep = in; v->group = z.group; v->start = f;
            v->stereo = z.smp->chans() > 1 || z.pan != 0;
            v->rate = std::pow (2.0, (e.key - z.root) * z.keyTrack / 1200.0 + z.tune / 1200.0);
            v->pos = z.offset + subFrac * v->rate * z.smp->sr / sr;
            // velocity: curva cuadrática atenuada por vel2gain (las capas de velocity ya cambian el timbre)
            v->gain = z.gain * (1 - in->vel2gain + in->vel2gain * e.vel * e.vel);
            const double p = jlimit (-1.0, 1.0, z.pan), hp = MathConstants<double>::halfPi, x = (p + 1) / 2;
            v->panL = std::cos (x * hp) * std::sqrt (2.0); v->panR = std::sin (x * hp) * std::sqrt (2.0);
            v->begin (f, sr, offF, e.vel, e.key);
            voices.push_back (std::move (v));
        }
    }

    // ------------------------------------------------------------------ render de un bloque
    void renderBlock (float* outL, float* outR, int n, int64 t0)
    {
        auto grow = [n] (std::vector<float>& v) { if ((int) v.size() < n) v.resize ((size_t) n); FloatVectorOperations::clear (v.data(), n); };
        for (auto& [id, c] : chans) { grow (c->l); grow (c->r); c->stereo = false; }
        for (auto& [id, s] : strips) { grow (s->l); grow (s->r); grow (s->bl); grow (s->br); }
        const double sr = sampleRate;
        // bend de cada canal para este bloque (avanza la línea de tiempo del parámetro)
        for (auto& [id, c] : chans)
        {
            if ((int) c->bendA.size() < n) { c->bendA.resize ((size_t) n); c->bendK.resize ((size_t) n); }
            for (int i = 0; i < n; ++i)
            {
                const double b = c->bend.tick (t0 + i);
                c->bendA[(size_t) i] = b;
                if (((t0 + i) & 127) == 0) c->bendQ = b;
                c->bendK[(size_t) i] = c->bendQ;
            }
        }
        // voces
        for (auto& v : voices)
        {
            if (v->done) continue;
            if (v->strip >= 0)
            {
                auto it = strips.find (v->strip); if (it == strips.end()) { v->done = true; continue; }
                v->render (it->second->l.data(), it->second->r.data(), n, t0, sr, 0);
                continue;
            }
            auto* c = chan (v->chId); if (! c) { v->done = true; continue; }
            v->bendA = c->bendA.data(); v->bendK = c->bendK.data();
            v->render (c->l.data(), c->r.data(), n, t0, sr, c->bendK[0]);
            if (v->stereo) c->stereo = true;
        }
        voices.erase (std::remove_if (voices.begin(), voices.end(), [] (auto& v) { return v->done; }), voices.end());
        // instrumentos plugin
        for (auto& [id, c] : chans) if (c->m.kind == "plugin" && c->m.inst >= 0) renderPluginInstrument (*c, n, t0);
        // canal: volumen + paneo -> pista
        for (auto& [id, c] : chans)
        {
            auto it = strips.find (c->m.mixer); if (it == strips.end()) it = strips.find (0);
            if (it == strips.end()) continue;
            auto& s = *it->second;
            for (int i = 0; i < n; ++i)
            {
                const double g = c->vol.tick (t0 + i), p = c->pan.tick (t0 + i);
                float l = (float) (c->l[(size_t) i] * g), r = (float) ((c->stereo ? c->r[(size_t) i] : c->l[(size_t) i]) * g);
                pan (l, r, p, c->stereo);
                s.l[(size_t) i] += l; s.r[(size_t) i] += r;
            }
        }
        // monitorización de la entrada
        if (monitorInput && haveIn)
            if (auto it = strips.find (monitorStrip); it != strips.end())
                for (int i = 0; i < n; ++i) { it->second->l[(size_t) i] += inL[(size_t) i]; it->second->r[(size_t) i] += inR[(size_t) i]; }
        // parámetros de plugins efecto
        if (! pluginParams.empty())
        {
            std::vector<PP> keep;
            for (auto& pp : pluginParams)
            {
                if (pp.f >= t0 + n) { keep.push_back (pp); continue; }
                bool used = false;
                for (auto& [id, s] : strips) for (auto& fx : s->fx) if (auto* pf = dynamic_cast<PluginFx*> (fx.get())) if (pf->inst == pp.inst) { pf->pending.push_back ({ pp.idx, pp.v }); used = true; }
                for (auto& [id, c] : chans) if (c->m.inst == pp.inst) { c->pendingParams.push_back ({ pp.idx, pp.v }); used = true; }
                juce::ignoreUnused (used);
            }
            pluginParams.swap (keep);
        }
        // pistas en orden topológico (las que envían antes que las que reciben)
        std::vector<int> order; std::set<int> done;
        std::function<void (int)> visit = [&] (int id)
        {
            if (done.count (id)) return; done.insert (id);
            for (auto& [uid, us] : strips) if (uid != 0) for (int r : us->m.routes) if (r == id) visit (uid);
            order.push_back (id);
        };
        for (auto& [id, s] : strips) visit (id);
        grow (mixL); grow (mixR);
        if (! stemIds.empty()) { stemL.resize (stemIds.size()); stemR.resize (stemIds.size()); for (size_t k = 0; k < stemIds.size(); ++k) { stemL[k].assign ((size_t) n, 0); stemR[k].assign ((size_t) n, 0); } }
        for (int id : order)
        {
            auto& s = *strips[id];
            // entrada directa retrasada (PDC) + entrada de otras pistas
            delayInPlace (s.l, s.r, s.dlL, s.dlR, s.dlW, s.inDelay, n);
            for (int i = 0; i < n; ++i) { s.l[(size_t) i] = (float) (s.l[(size_t) i] * s.gain.tick (t0 + i)) + s.bl[(size_t) i]; s.r[(size_t) i] = (float) (s.r[(size_t) i] * s.gain.value) + s.br[(size_t) i]; }
            // nota: en graph.ts la ganancia de entrada se aplica antes de sumar las otras pistas; aquí igual (bl/br no pasan por gain)
            for (auto& fx : s.fx) if (fx) fx->process (s.l.data(), s.r.data(), n, t0);
            float pl = 0, pr = 0;
            for (int i = 0; i < n; ++i)
            {
                float l = s.l[(size_t) i], r = s.r[(size_t) i];
                pan (l, r, s.pan.tick (t0 + i), true);
                const double g = s.vol.tick (t0 + i) * s.mute.tick (t0 + i);
                l = (float) (l * g); r = (float) (r * g);
                pl = jmax (pl, std::abs (l)); pr = jmax (pr, std::abs (r));
                s.l[(size_t) i] = l; s.r[(size_t) i] = r;
            }
            s.peakL = jmax (s.peakL.load(), pl); s.peakR = jmax (s.peakR.load(), pr);
            if (pl > 1 || pr > 1) s.clip = true;
            for (size_t k = 0; k < stemIds.size(); ++k) if (stemIds[k] == id) { std::memcpy (stemL[k].data(), s.l.data(), (size_t) n * 4); std::memcpy (stemR[k].data(), s.r.data(), (size_t) n * 4); }
            if (id == 0) { for (int i = 0; i < n; ++i) { mixL[(size_t) i] += s.l[(size_t) i]; mixR[(size_t) i] += s.r[(size_t) i]; } continue; }
            for (int r : s.m.routes)
            {
                auto dt = strips.find (r); if (dt == strips.end()) continue;
                auto& line = s.edgeLines[r]; int& w = s.edgeW[r];
                std::vector<float> L (s.l.begin(), s.l.begin() + n), R (s.r.begin(), s.r.begin() + n);
                delayInPlace (L, R, line.first, line.second, w, s.edgeDelay[r], n);
                for (int i = 0; i < n; ++i) { dt->second->bl[(size_t) i] += L[(size_t) i]; dt->second->br[(size_t) i] += R[(size_t) i]; }
            }
        }
        float ml = 0, mr = 0;
        for (int i = 0; i < n; ++i)
        {
            const double g = masterVol.tick (t0 + i);
            outL[i] = (float) (mixL[(size_t) i] * g); outR[i] = (float) (mixR[(size_t) i] * g);
            ml = jmax (ml, std::abs (outL[i])); mr = jmax (mr, std::abs (outR[i]));
        }
        masterPeakL = jmax (masterPeakL.load(), ml); masterPeakR = jmax (masterPeakR.load(), mr);
        // metrónomo directo a la salida
        for (auto& v : clickVoices) if (! v->done) v->render (outL, outR, n, t0, sr, 0);
        clickVoices.erase (std::remove_if (clickVoices.begin(), clickVoices.end(), [] (auto& v) { return v->done; }), clickVoices.end());
    }

    static void delayInPlace (std::vector<float>& l, std::vector<float>& r, std::vector<float>& dl, std::vector<float>& dr, int& w, int delay, int n)
    {
        if (delay <= 0) return;
        const int L = delay + 1;
        if ((int) dl.size() != L) { dl.assign ((size_t) L, 0); dr.assign ((size_t) L, 0); w = 0; }
        for (int i = 0; i < n; ++i)
        {
            const float xl = l[(size_t) i], xr = r[(size_t) i];
            int rp = w - delay; if (rp < 0) rp += L;
            l[(size_t) i] = dl[(size_t) rp]; r[(size_t) i] = dr[(size_t) rp];
            dl[(size_t) w] = xl; dr[(size_t) w] = xr;
            w = (w + 1) % L;
        }
    }

    void renderPluginInstrument (ChannelS& c, int n, int64 t0)
    {
        CriticalSection* lock = nullptr;
        auto* p = plugins ? plugins->find (c.m.inst, lock) : nullptr;
        auto& fm = futureMidi[c.m.id];
        MidiBuffer midi;
        // MIDI de este bloque (con su offset exacto)
        std::vector<TimedMidi> keep;
        for (auto& tm : fm) { if (tm.f < t0 + n) midi.addEvent (tm.m, (int) jlimit ((int64) 0, (int64) n - 1, tm.f - t0)); else keep.push_back (tm); }
        fm.swap (keep);
        for (const auto m : c.midi) midi.addEvent (m.getMessage(), jmin (m.samplePosition, n - 1));
        c.midi.clear();
        if (! p) return;
        const ScopedLock sl (*lock);
        for (auto& [i, v] : c.pendingParams) if (auto* prm = p->getParameters()[i]) prm->setValueNotifyingHost (v);
        c.pendingParams.clear();
        const int ch = jmax (2, p->getTotalNumInputChannels(), p->getTotalNumOutputChannels());
        c.pbuf.setSize (ch, n, false, false, true); c.pbuf.clear();
        if (! p->isSuspended()) p->processBlock (c.pbuf, midi);
        const int po = p->getTotalNumOutputChannels();
        if (po <= 0) return;
        FloatVectorOperations::add (c.l.data(), c.pbuf.getReadPointer (0), n);
        FloatVectorOperations::add (c.r.data(), c.pbuf.getReadPointer (jmin (1, po - 1)), n);
        c.stereo = true;
    }
};

} // namespace pe
