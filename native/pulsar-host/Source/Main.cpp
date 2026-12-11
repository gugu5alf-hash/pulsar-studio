// pulsar-host: proceso auxiliar de Pulsar Studio que aloja plugins nativos (VST3; AudioUnit en macOS).
//
// Lo lanza la app de escritorio (electron/main.cjs) y se comunica por stdin/stdout con tramas binarias:
//   [u32 longitud][u8 tipo][datos]        (little-endian; longitud = 1 + bytes de datos)
//   tipo 1  JSON   petición  {"id":n,"cmd":"...",...}  → respuesta {"id":n,"ok":true,"result":...} | {"id":n,"ok":false,"error":"..."}
//                  eventos   {"event":"param"|"gesture"|"latency"|"editorClosed"|"scanProgress",...}
//   tipo 2  AUDIO  petición  u32 inst, u32 seq, u32 frames, u32 inCh, u32 nEv, nEv×{u32 offset,u8 st,u8 d1,u8 d2,u8 0},
//                            u32 nPar, nPar×{u32 índice, f32 valor 0..1}  (se aplican antes del bloque), float32 planar[inCh×frames]
//   tipo 3  AUDIO  respuesta u32 inst, u32 seq, u32 frames, u32 outCh, float32 planar[outCh×frames]
//
// El escaneo de plugins se hace en procesos hijos (pulsar-host --scan <formato> <archivo>) para que un plugin
// que se cuelga o se bloquea no tumbe el host. Las ventanas de editor son ventanas nativas de JUCE.
#include <juce_audio_processors/juce_audio_processors.h>
#include <juce_audio_utils/juce_audio_utils.h>
#include <juce_gui_basics/juce_gui_basics.h>
#include <cstdio>
#include <mutex>
#include <map>
#include "Engine.h"
#if JUCE_WINDOWS
 #include <io.h>
 #include <fcntl.h>
#endif

using namespace juce;

//==============================================================================
namespace io
{
    static std::mutex outLock;

    static bool readExact (void* dst, size_t n)
    {
        auto* p = static_cast<char*> (dst);
        while (n > 0)
        {
            auto r = std::fread (p, 1, n, stdin);
            if (r == 0) return false;
            p += r; n -= r;
        }
        return true;
    }

    static void writeFrame (uint8 type, const void* data, size_t len)
    {
        std::lock_guard<std::mutex> g (outLock);
        uint32 total = (uint32) len + 1;
        std::fwrite (&total, 4, 1, stdout);
        std::fwrite (&type, 1, 1, stdout);
        if (len) std::fwrite (data, 1, len, stdout);
        std::fflush (stdout);
    }

    static void sendJson (const var& v)
    {
        auto s = JSON::toString (v, true);
        auto utf8 = s.toRawUTF8();
        writeFrame (1, utf8, std::strlen (utf8));
    }
}

static var obj() { return var (new DynamicObject()); }
static void set (var& o, const Identifier& k, const var& v) { o.getDynamicObject()->setProperty (k, v); }

static var describe (const PluginDescription& d)
{
    auto o = obj();
    set (o, "id", d.createIdentifierString());
    set (o, "name", d.name);
    set (o, "descriptiveName", d.descriptiveName);
    set (o, "format", d.pluginFormatName);
    set (o, "category", d.category);
    set (o, "manufacturer", d.manufacturerName);
    set (o, "version", d.version);
    set (o, "fileOrIdentifier", d.fileOrIdentifier);
    set (o, "uniqueId", d.uniqueId);
    set (o, "deprecatedUid", d.deprecatedUid);
    set (o, "isInstrument", d.isInstrument);
    set (o, "inputs", d.numInputChannels);
    set (o, "outputs", d.numOutputChannels);
    return o;
}

static PluginDescription descFromVar (const var& v)
{
    PluginDescription d;
    d.name = v["name"].toString();
    d.descriptiveName = v["descriptiveName"].toString();
    d.pluginFormatName = v["format"].toString();
    d.category = v["category"].toString();
    d.manufacturerName = v["manufacturer"].toString();
    d.version = v["version"].toString();
    d.fileOrIdentifier = v["fileOrIdentifier"].toString();
    d.uniqueId = (int) v["uniqueId"];
    d.deprecatedUid = (int) v["deprecatedUid"];
    d.isInstrument = (bool) v["isInstrument"];
    d.numInputChannels = (int) v["inputs"];
    d.numOutputChannels = (int) v["outputs"];
    return d;
}

static void addFormats (AudioPluginFormatManager& fm)
{
   #if JUCE_PLUGINHOST_VST3
    fm.addFormat (new VST3PluginFormat());
   #endif
   #if JUCE_PLUGINHOST_AU && JUCE_MAC
    fm.addFormat (new AudioUnitPluginFormat());
   #endif
}

//==============================================================================
class EditorWindow : public DocumentWindow
{
public:
    EditorWindow (const String& title, AudioProcessorEditor* ed, std::function<void()> onCloseIn)
        : DocumentWindow (title, Colour (0xff2b3136), DocumentWindow::closeButton | DocumentWindow::minimiseButton),
          onClose (std::move (onCloseIn))
    {
        setUsingNativeTitleBar (true);
        setContentOwned (ed, true);
        setResizable (ed->isResizable(), false);
        centreWithSize (getWidth(), getHeight());
        setAlwaysOnTop (true);
        setVisible (true);
        toFront (true);
    }
    void closeButtonPressed() override { if (onClose) onClose(); }
private:
    std::function<void()> onClose;
};

//==============================================================================
struct Instance : private AudioProcessorParameter::Listener, private AudioProcessorListener
{
    int id = 0;
    std::unique_ptr<AudioPluginInstance> plugin;
    CriticalSection lock;
    double sampleRate = 44100;
    int blockSize = 128;
    AudioBuffer<float> buffer;
    MidiBuffer midi;
    std::unique_ptr<EditorWindow> editor;
    std::atomic<bool> fromHost { false };
    int lastLatency = 0;

    Instance (int i, std::unique_ptr<AudioPluginInstance> p, double sr, int bs)
        : id (i), plugin (std::move (p)), sampleRate (sr), blockSize (bs)
    {
        plugin->enableAllBuses();
        plugin->prepareToPlay (sampleRate, blockSize);
        buffer.setSize (jmax (2, plugin->getTotalNumInputChannels(), plugin->getTotalNumOutputChannels()), blockSize);
        for (auto* prm : plugin->getParameters()) prm->addListener (this);
        plugin->addListener (this);
        lastLatency = plugin->getLatencySamples();
    }

    ~Instance() override
    {
        editor.reset();
        for (auto* prm : plugin->getParameters()) prm->removeListener (this);
        plugin->removeListener (this);
        const ScopedLock sl (lock);
        plugin->releaseResources();
    }

    void prepare (double sr, int bs)
    {
        const ScopedLock sl (lock);
        sampleRate = sr; blockSize = bs;
        plugin->releaseResources();
        plugin->prepareToPlay (sr, bs);
        buffer.setSize (jmax (2, plugin->getTotalNumInputChannels(), plugin->getTotalNumOutputChannels()), bs);
    }

    var info() const
    {
        auto o = obj();
        set (o, "inst", id);
        set (o, "name", plugin->getName());
        set (o, "isInstrument", plugin->getPluginDescription().isInstrument || plugin->acceptsMidi());
        set (o, "inputs", plugin->getTotalNumInputChannels());
        set (o, "outputs", plugin->getTotalNumOutputChannels());
        set (o, "latency", plugin->getLatencySamples());
        set (o, "hasEditor", plugin->hasEditor());
        set (o, "params", params());
        return o;
    }

    var params() const
    {
        Array<var> arr;
        for (auto* p : plugin->getParameters())
        {
            if (arr.size() >= 2048) break;
            auto o = obj();
            set (o, "index", p->getParameterIndex());
            set (o, "name", p->getName (64));
            set (o, "value", p->getValue());
            set (o, "def", p->getDefaultValue());
            set (o, "text", p->getCurrentValueAsText());
            set (o, "label", p->getLabel());
            set (o, "steps", p->getNumSteps());
            set (o, "automatable", p->isAutomatable());
            arr.add (o);
        }
        return arr;
    }

    // ---- audio (hilo lector) ----
    void process (const uint8* data, size_t len, uint32 seq)
    {
        auto rd = [&] (size_t off) { uint32 v; std::memcpy (&v, data + off, 4); return v; };
        const uint32 frames = rd (8), inCh = rd (12), nEv = rd (16);
        size_t off = 20;
        if (frames == 0 || frames > 16384) return;
        midi.clear();
        for (uint32 e = 0; e < nEv && off + 8 <= len; ++e, off += 8)
        {
            const auto o = (int) jmin (rd (off), frames - 1);
            const uint8 st = data[off + 4], d1 = data[off + 5], d2 = data[off + 6];
            midi.addEvent (MidiMessage (st, d1, d2), o);
        }
        // automatización de parámetros (al inicio del bloque)
        uint32 nPar = off + 4 <= len ? rd (off) : 0;
        off += 4;
        const auto& prms = plugin->getParameters();
        for (uint32 k = 0; k < nPar && off + 8 <= len; ++k, off += 8)
        {
            const auto idx = (int) rd (off);
            float v; std::memcpy (&v, data + off + 4, 4);
            if (auto* prm = prms[idx]) { fromHost = true; prm->setValueNotifyingHost (jlimit (0.0f, 1.0f, v)); fromHost = false; }
        }
        const auto* in = reinterpret_cast<const float*> (data + off);
        const size_t inFloats = (len - off) / 4;
        const int outCh = 2;
        HeapBlock<float> out ((size_t) outCh * frames + 4, true);
        {
            const ScopedLock sl (lock);
            if ((int) frames > blockSize)
            {
                blockSize = (int) frames;
                plugin->releaseResources();
                plugin->prepareToPlay (sampleRate, blockSize);
            }
            const int chans = jmax (2, plugin->getTotalNumInputChannels(), plugin->getTotalNumOutputChannels());
            buffer.setSize (chans, (int) frames, false, false, true);
            buffer.clear();
            for (uint32 c = 0; c < inCh && c < (uint32) chans; ++c)
                if ((size_t) (c + 1) * frames <= inFloats)
                    buffer.copyFrom ((int) c, 0, in + (size_t) c * frames, (int) frames);
            if (! plugin->isSuspended())
                plugin->processBlock (buffer, midi);
            const int pOut = plugin->getTotalNumOutputChannels();
            for (int c = 0; c < outCh; ++c)
            {
                const int src = pOut <= 0 ? -1 : jmin (c, pOut - 1);
                if (src >= 0) std::memcpy (out.get() + (size_t) c * frames, buffer.getReadPointer (src), frames * 4);
            }
        }
        MemoryOutputStream m;
        m.writeInt ((int) id); m.writeInt ((int) seq); m.writeInt ((int) frames); m.writeInt (outCh);
        m.write (out.get(), (size_t) outCh * frames * 4);
        io::writeFrame (3, m.getData(), m.getDataSize());
    }

private:
    void parameterValueChanged (int index, float value) override
    {
        if (fromHost) return; // eco de un cambio pedido por la app
        auto o = obj(); set (o, "event", "param"); set (o, "inst", id); set (o, "index", index); set (o, "value", value);
        if (auto* p = plugin->getParameters()[index]) set (o, "text", p->getCurrentValueAsText());
        io::sendJson (o);
    }
    void parameterGestureChanged (int index, bool starting) override
    {
        auto o = obj(); set (o, "event", "gesture"); set (o, "inst", id); set (o, "index", index); set (o, "start", starting);
        io::sendJson (o);
    }
    void audioProcessorParameterChanged (AudioProcessor*, int, float) override {}
    void audioProcessorChanged (AudioProcessor*, const ChangeDetails& d) override
    {
        if (d.latencyChanged && plugin->getLatencySamples() != lastLatency)
        {
            lastLatency = plugin->getLatencySamples();
            auto o = obj(); set (o, "event", "latency"); set (o, "inst", id); set (o, "latency", lastLatency);
            io::sendJson (o);
        }
    }
};

//==============================================================================
class Host
{
public:
    Host() { addFormats (formats); }

    void handleJson (const var& req)
    {
        const var id = req["id"];
        auto reply = [id] (bool ok, const var& payload)
        {
            auto o = obj(); set (o, "id", id); set (o, "ok", ok); set (o, ok ? "result" : "error", payload);
            io::sendJson (o);
        };
        const String cmd = req["cmd"].toString();
        try
        {
            if (cmd == "hello")
            {
                auto o = obj();
                Array<var> f; for (auto* fmt : formats.getFormats()) f.add (fmt->getName());
                set (o, "formats", f);
                set (o, "version", String (JUCE_APPLICATION_VERSION_STRING));
                set (o, "juce", SystemStats::getJUCEVersion());
                set (o, "platform", SystemStats::getOperatingSystemName());
                reply (true, o);
            }
            else if (cmd == "scan") scan (req, reply);
            else if (cmd == "create")
            {
                String err;
                const auto desc = descFromVar (req["desc"]);
                double sr = (double) req.getProperty ("sampleRate", 44100.0);
                int bs = (int) req.getProperty ("blockSize", 128);
                // con el motor nativo en marcha, los plugins en vivo trabajan a la frecuencia y el buffer del dispositivo
                if ((bool) req.getProperty ("engine", false))
                    if (auto* d = deviceManager.getCurrentAudioDevice()) { sr = d->getCurrentSampleRate(); bs = jmax (bs, d->getCurrentBufferSizeSamples()); }
                auto p = formats.createPluginInstance (desc, sr, bs, err);
                if (! p) { reply (false, err.isEmpty() ? String ("no se pudo crear el plugin") : err); return; }
                const int inst = (int) req["inst"];
                auto in = std::make_unique<Instance> (inst, std::move (p), sr, bs);
                auto info = in->info();
                { std::lock_guard<std::mutex> g (instLock); instances[inst] = std::move (in); }
                reply (true, info);
            }
            else if (cmd.startsWith ("engine.")) engineCommand (cmd, req, reply);
            else if (cmd == "destroy")
            {
                std::unique_ptr<Instance> dead;
                { std::lock_guard<std::mutex> g (instLock); auto it = instances.find ((int) req["inst"]); if (it != instances.end()) { dead = std::move (it->second); instances.erase (it); } }
                dead.reset();
                reply (true, true);
            }
            else
            {
                auto* in = find ((int) req["inst"]);
                if (! in) { reply (false, "instancia desconocida"); return; }
                if (cmd == "params") reply (true, in->params());
                else if (cmd == "info") reply (true, in->info());
                else if (cmd == "prepare") { in->prepare ((double) req["sampleRate"], (int) req["blockSize"]); reply (true, true); }
                else if (cmd == "setParam")
                {
                    auto* prm = in->plugin->getParameters()[(int) req["index"]];
                    if (! prm) { reply (false, "parámetro inexistente"); return; }
                    in->fromHost = true;
                    prm->setValueNotifyingHost (jlimit (0.0f, 1.0f, (float) (double) req["value"]));
                    in->fromHost = false;
                    reply (true, prm->getCurrentValueAsText());
                }
                else if (cmd == "getState")
                {
                    MemoryBlock mb;
                    { const ScopedLock sl (in->lock); in->plugin->getStateInformation (mb); }
                    reply (true, mb.toBase64Encoding());
                }
                else if (cmd == "setState")
                {
                    MemoryBlock mb;
                    if (! mb.fromBase64Encoding (req["data"].toString())) { reply (false, "estado no válido"); return; }
                    { const ScopedLock sl (in->lock); in->plugin->setStateInformation (mb.getData(), (int) mb.getSize()); }
                    reply (true, in->params());
                }
                else if (cmd == "openEditor")
                {
                    if (in->editor) { in->editor->toFront (true); reply (true, true); return; }
                    if (Desktop::getInstance().getDisplays().getPrimaryDisplay() == nullptr) { reply (false, "no hay pantalla disponible para abrir la ventana del plugin"); return; }
                    AudioProcessorEditor* ed = in->plugin->hasEditor() ? in->plugin->createEditorIfNeeded() : nullptr;
                    if (ed == nullptr) ed = new GenericAudioProcessorEditor (*in->plugin);
                    const int instId = in->id;
                    in->editor = std::make_unique<EditorWindow> (in->plugin->getName(), ed, [this, instId]
                    {
                        MessageManager::callAsync ([this, instId]
                        {
                            if (auto* i = find (instId)) i->editor.reset();
                            auto o = obj(); set (o, "event", "editorClosed"); set (o, "inst", instId); io::sendJson (o);
                        });
                    });
                    auto o = obj(); set (o, "width", in->editor->getWidth()); set (o, "height", in->editor->getHeight());
                    reply (true, o);
                }
                else if (cmd == "closeEditor") { in->editor.reset(); reply (true, true); }
                else reply (false, "comando desconocido: " + cmd);
            }
        }
        catch (const std::exception& e) { reply (false, String (e.what())); }
    }

    void handleAudio (const uint8* data, size_t len)
    {
        if (len < 20) return;
        uint32 inst, seq; std::memcpy (&inst, data, 4); std::memcpy (&seq, data + 4, 4);
        std::lock_guard<std::mutex> g (instLock); // evita destruir la instancia mientras procesa
        auto it = instances.find ((int) inst);
        if (it == instances.end())
        {
            // instancia inexistente: devuelve silencio para no bloquear el puente
            uint32 frames; std::memcpy (&frames, data + 8, 4);
            if (frames > 16384) return;
            MemoryOutputStream m; m.writeInt ((int) inst); m.writeInt ((int) seq); m.writeInt ((int) frames); m.writeInt (2);
            HeapBlock<float> z ((size_t) frames * 2, true); m.write (z.get(), (size_t) frames * 8);
            io::writeFrame (3, m.getData(), m.getDataSize());
            return;
        }
        it->second->process (data, len, seq);
    }

    void shutdown()
    {
        meterTimer.reset();
        if (engine) { deviceManager.removeAudioCallback (engine.get()); deviceManager.closeAudioDevice(); }
        liveEngine.store (nullptr);
        engine.reset();
        std::lock_guard<std::mutex> g (instLock); instances.clear();
    }

    /** tipo 4: muestra para el motor  [u32 idLen][id][u32 canales][u32 frames][f64 sr][float32 planar] */
    void handleSample (const uint8* data, size_t len)
    {
        auto rd = [&] (size_t off) { uint32 v; std::memcpy (&v, data + off, 4); return v; };
        if (len < 4) return;
        const uint32 idLen = rd (0);
        if (4 + idLen + 16 > len) return;
        const String id = String::fromUTF8 ((const char*) data + 4, (int) idLen);
        size_t off = 4 + idLen;
        const uint32 ch = rd (off), frames = rd (off + 4); double sr; std::memcpy (&sr, data + off + 8, 8);
        off += 16;
        if (ch == 0 || ch > 8 || (size_t) ch * frames * 4 > len - off) { if (ch == 0) ensureEngine().removeSample (id); return; }
        auto sd = std::make_shared<pe::SampleData>();
        sd->sr = sr; sd->buf.setSize ((int) ch, (int) frames);
        for (uint32 c = 0; c < ch; ++c) std::memcpy (sd->buf.getWritePointer ((int) c), data + off + (size_t) c * frames * 4, (size_t) frames * 4);
        ensureEngine().addSample (id, sd);
    }

private:
    AudioPluginFormatManager formats;
    std::mutex instLock;
    std::map<int, std::unique_ptr<Instance>> instances;

    //==========================================================================
    // Motor nativo
    AudioDeviceManager deviceManager;
    bool deviceInit = false;
    pe::PluginAccess access;
    std::unique_ptr<pe::Engine> engine;
    struct MeterTimer : Timer { std::function<void()> cb; void timerCallback() override { cb(); } };
    std::unique_ptr<MeterTimer> meterTimer;
    // grabación de la entrada
    CriticalSection recLock; std::vector<std::vector<float>> recData; std::atomic<bool> recording { false }; int64 recStart = 0;

public:
    std::atomic<pe::Engine*> liveEngine { nullptr };
    /** Vía rápida desde el hilo lector de stdin: los eventos en vivo (notas, bend…) van directos a la cola del motor
        sin pasar por el hilo de mensajes, que puede estar ocupado (ventanas de plugins, medidores). */
    bool fastEvents (const var& req)
    {
        if (req["cmd"].toString() != "engine.ev" || ! req["id"].isVoid()) return false;
        auto* e = liveEngine.load(); if (! e) return false;
        e->post (parseEvents (req["evs"], req.getProperty ("ts", 0.0)));
        return true;
    }
private:
    pe::Engine& ensureEngine()
    {
        if (! engine)
        {
            access.find = [this] (int inst, CriticalSection*& lock) -> AudioPluginInstance*
            {
                std::unique_lock<std::mutex> g (instLock, std::try_to_lock);
                if (! g.owns_lock()) return nullptr; // se está creando/destruyendo un plugin: este bloque lo salta
                auto it = instances.find (inst);
                if (it == instances.end()) return nullptr;
                lock = &it->second->lock;
                return it->second->plugin.get();
            };
            engine = std::make_unique<pe::Engine> (&access);
            liveEngine.store (engine.get());
        }
        return *engine;
    }

    static var deviceState (AudioDeviceManager& dm)
    {
        auto o = obj();
        auto* d = dm.getCurrentAudioDevice();
        set (o, "type", dm.getCurrentAudioDeviceType());
        if (d)
        {
            auto setup = dm.getAudioDeviceSetup();
            set (o, "output", setup.outputDeviceName); set (o, "input", setup.inputDeviceName);
            set (o, "sampleRate", d->getCurrentSampleRate()); set (o, "bufferSize", d->getCurrentBufferSizeSamples());
            Array<var> rates, sizes; for (auto r : d->getAvailableSampleRates()) rates.add (r); for (auto b : d->getAvailableBufferSizes()) sizes.add (b);
            set (o, "rates", rates); set (o, "sizes", sizes);
            set (o, "inputChannels", d->getActiveInputChannels().countNumberOfSetBits());
            set (o, "outputChannels", d->getActiveOutputChannels().countNumberOfSetBits());
            set (o, "inputLatency", d->getInputLatencyInSamples()); set (o, "outputLatency", d->getOutputLatencyInSamples());
            set (o, "open", d->isOpen()); set (o, "playing", d->isPlaying());
            Array<var> inNames, outNames; for (auto& n : d->getInputChannelNames()) inNames.add (n); for (auto& n : d->getOutputChannelNames()) outNames.add (n);
            set (o, "inputNames", inNames); set (o, "outputNames", outNames);
            set (o, "hasControlPanel", d->hasControlPanel());
        }
        else set (o, "open", false);
        return o;
    }

    static pe::ModelM parseModel (const var& v)
    {
        pe::ModelM m;
        m.masterVol = (double) v.getProperty ("masterVol", 0.8);
        m.bpm = (double) v.getProperty ("bpm", 120.0);
        if (auto* a = v["automated"].getArray()) for (auto& x : *a) m.automated.push_back (x.toString());
        static const std::map<String, int> waves { { "sine", 0 }, { "triangle", 1 }, { "square", 2 }, { "sawtooth", 3 } };
        if (auto* a = v["channels"].getArray())
            for (auto& c : *a)
            {
                pe::ChannelM ch;
                ch.id = c["id"].toString(); ch.kind = c["kind"].toString(); ch.mixer = (int) c["mixer"];
                ch.vol = c["vol"]; ch.pan = c["pan"]; ch.mute = c["mute"]; ch.bendRange = c.getProperty ("bendRange", 2.0); ch.bend = c.getProperty ("bend", 0.0);
                ch.sampleId = c["sampleId"].toString(); ch.instrumentId = c["instrumentId"].toString(); ch.inst = c.getProperty ("inst", -1);
                const var sp = c["sampler"];
                if (sp.isObject()) { ch.root = sp["root"]; ch.attack = sp["attack"]; ch.release = sp["release"]; ch.startOffset = sp["startOffset"]; ch.pitch = sp["pitch"]; ch.reverse = sp["reverse"]; ch.cut = sp["cut"]; }
                const var sy = c["synth"];
                if (sy.isObject())
                {
                    ch.sa = sy["attack"]; ch.sd = sy["decay"]; ch.ss = sy["sustain"]; ch.sr = sy["release"]; ch.cutoff = sy["cutoff"]; ch.reso = sy["resonance"]; ch.filterEnv = sy["filterEnv"]; ch.glide = sy["glide"];
                    if (auto* oa = sy["osc"].getArray())
                        for (int i = 0; i < 3 && i < oa->size(); ++i)
                        {
                            const var o = (*oa)[i];
                            auto it = waves.find (o["wave"].toString());
                            ch.osc[i].wave = it == waves.end() ? 3 : it->second; ch.osc[i].level = o["level"]; ch.osc[i].coarse = o["coarse"]; ch.osc[i].fine = o["fine"];
                        }
                }
                m.channels.push_back (ch);
            }
        if (auto* a = v["mixer"].getArray())
            for (auto& x : *a)
            {
                pe::StripM s;
                s.id = x["id"]; s.vol = x["vol"]; s.pan = x["pan"]; s.gain = x.getProperty ("gain", 1.0); s.muted = x["muted"];
                if (auto* r = x["routes"].getArray()) for (auto& y : *r) s.routes.push_back ((int) y);
                if (auto* fa = x["fx"].getArray())
                    for (auto& fx : *fa)
                    {
                        pe::FxM f;
                        if (fx.isObject())
                        {
                            f.key = fx["key"].toString(); f.type = fx["type"].toString(); f.enabled = fx["enabled"]; f.mix = fx["mix"]; f.inst = fx.getProperty ("inst", -1);
                            if (auto* po = fx["params"].getDynamicObject()) for (auto& p : po->getProperties()) f.params[p.name.toString()] = (double) p.value;
                        }
                        else f.enabled = false;
                        s.fx.push_back (f);
                    }
                m.mixer.push_back (s);
            }
        return m;
    }

    static std::vector<pe::Event> parseEvents (const var& arr, double ts = 0)
    {
        std::vector<pe::Event> out;
        auto* a = arr.getArray(); if (! a) return out;
        static const std::map<String, pe::Event::Kind> kinds { { "note", pe::Event::Note }, { "off", pe::Event::Off }, { "sample", pe::Event::Sample }, { "param", pe::Event::ParamEv },
                                                               { "bend", pe::Event::Bend }, { "click", pe::Event::Click }, { "stopAll", pe::Event::StopAll }, { "tempo", pe::Event::Tempo } };
        for (auto& v : *a)
        {
            auto it = kinds.find (v["k"].toString()); if (it == kinds.end()) continue;
            pe::Event e; e.kind = it->second;
            e.t = v.getProperty ("t", 0.0); e.ch = v["ch"].toString(); e.target = v["target"].toString(); e.key = v.getProperty ("key", 0); e.vid = v.getProperty ("vid", 0);
            e.mixer = v.getProperty ("mixer", 0); e.vel = v.getProperty ("vel", 0.8); e.dur = v.getProperty ("dur", -1.0); e.off = v.getProperty ("off", 0.0);
            e.gain = v.getProperty ("gain", 1.0); e.rate = v.getProperty ("rate", 1.0); e.v = v.getProperty ("v", 0.0); e.ramp = v.getProperty ("ramp", false);
            e.cutoff = v.getProperty ("cutoff", -1.0); e.sid = v["sid"].toString(); e.accent = v.getProperty ("accent", false);
            if (e.kind == pe::Event::Note && e.t <= 0) e.ts = ts;
            out.push_back (std::move (e));
        }
        return out;
    }

    // muestras de instrumentos leídas de disco (FLAC/WAV/OGG/AIFF), compartidas entre instrumentos
    std::map<String, pe::SampleRef> fileCache;
    AudioFormatManager audioFormats;
    pe::SampleRef loadFile (const String& path, String& err)
    {
        if (auto it = fileCache.find (path); it != fileCache.end()) return it->second;
        if (audioFormats.getNumKnownFormats() == 0) audioFormats.registerBasicFormats();
        File f (path);
        std::unique_ptr<AudioFormatReader> r (audioFormats.createReaderFor (f));
        if (! r) { err = "no se pudo leer " + path; return nullptr; }
        auto sd = std::make_shared<pe::SampleData>();
        sd->sr = r->sampleRate;
        sd->buf.setSize ((int) jmin (2u, r->numChannels), (int) r->lengthInSamples);
        r->read (&sd->buf, 0, (int) r->lengthInSamples, 0, true, sd->buf.getNumChannels() > 1);
        fileCache[path] = sd;
        return sd;
    }

    pe::InstrumentRef parseInstrument (const var& v, String& err)
    {
        auto in = std::make_shared<pe::Instrument>();
        in->id = v["id"].toString(); in->vel2gain = v.getProperty ("vel2gain", 1.0);
        int missing = 0;
        if (auto* zs = v["zones"].getArray())
            for (auto& z : *zs)
            {
                pe::Zone zo;
                if (z.hasProperty ("file")) { String e; zo.sid = z["file"].toString(); zo.smp = loadFile (zo.sid, e); if (! zo.smp) { ++missing; err = e; } }
                else { zo.sid = z["sid"].toString(); zo.smp = ensureEngine().sampleById (zo.sid); }
                zo.lokey = z.getProperty ("lokey", 0); zo.hikey = z.getProperty ("hikey", 127); zo.lovel = z.getProperty ("lovel", 0); zo.hivel = z.getProperty ("hivel", 127);
                zo.root = z.getProperty ("root", 60); zo.tune = z.getProperty ("tune", 0.0); zo.gain = z.getProperty ("gain", 1.0); zo.pan = z.getProperty ("pan", 0.0);
                zo.loopStart = (int64) (double) z.getProperty ("loopStart", -1.0); zo.loopEnd = (int64) (double) z.getProperty ("loopEnd", -1.0); zo.loopSustainOnly = z.getProperty ("loopSustain", false);
                zo.a = z.getProperty ("a", 0.002); zo.h = z.getProperty ("h", 0.0); zo.d = z.getProperty ("d", 0.0); zo.s = z.getProperty ("s", 1.0); zo.r = z.getProperty ("r", 0.25);
                zo.offset = z.getProperty ("offset", 0.0); zo.group = z.getProperty ("group", 0); zo.offBy = z.getProperty ("offBy", 0); zo.oneShot = z.getProperty ("oneShot", false);
                zo.keyTrack = z.getProperty ("keyTrack", 100.0); zo.cutoff = z.getProperty ("cutoff", 0.0); zo.reso = z.getProperty ("reso", 0.0);
                zo.fegDepth = z.getProperty ("fegDepth", 0.0); zo.fegDelay = z.getProperty ("fegDelay", 0.0); zo.fegA = z.getProperty ("fegA", 0.0); zo.fegH = z.getProperty ("fegH", 0.0);
                zo.fegD = z.getProperty ("fegD", 0.0); zo.fegS = z.getProperty ("fegS", 1.0); zo.fegR = z.getProperty ("fegR", 0.25); zo.cutVel = z.getProperty ("cutVel", 0.0);
                zo.cutKey = z.getProperty ("cutKey", 0.0); zo.fegVel = z.getProperty ("fegVel", 0.0);
                zo.seqLength = z.getProperty ("seqLength", 0); zo.seqPosition = z.getProperty ("seqPosition", 1);
                in->zones.push_back (zo);
            }
        if (missing) err = String (missing) + " muestras no se pudieron leer (" + err + ")";
        return in;
    }

    template <typename Reply>
    void engineCommand (const String& cmd, const var& req, Reply reply)
    {
        if (! deviceInit) { deviceInit = true; deviceManager.initialise (0, 0, nullptr, false); deviceManager.closeAudioDevice(); }
        if (cmd == "engine.devices")
        {
            auto o = obj(); Array<var> types;
            for (auto* t : deviceManager.getAvailableDeviceTypes())
            {
                t->scanForDevices();
                auto to = obj(); set (to, "name", t->getTypeName());
                Array<var> outs, ins; for (auto& n : t->getDeviceNames (false)) outs.add (n); for (auto& n : t->getDeviceNames (true)) ins.add (n);
                set (to, "outputs", outs); set (to, "inputs", ins); set (to, "separateIO", t->hasSeparateInputsAndOutputs());
                types.add (to);
            }
            set (o, "types", types); set (o, "current", deviceState (deviceManager));
            reply (true, o);
        }
        else if (cmd == "engine.open")
        {
            auto& e = ensureEngine();
            const String type = req["type"].toString();
            if (type.isNotEmpty() && type != deviceManager.getCurrentAudioDeviceType()) deviceManager.setCurrentAudioDeviceType (type, true);
            auto setup = deviceManager.getAudioDeviceSetup();
            if (req.hasProperty ("output")) setup.outputDeviceName = req["output"].toString();
            if (req.hasProperty ("input")) setup.inputDeviceName = req["input"].toString();
            if ((double) req.getProperty ("sampleRate", 0.0) > 0) setup.sampleRate = (double) req["sampleRate"];
            if ((int) req.getProperty ("bufferSize", 0) > 0) setup.bufferSize = (int) req["bufferSize"];
            if (auto* t = deviceManager.getCurrentDeviceTypeObject())
            {
                t->scanForDevices();
                const auto outs = t->getDeviceNames (false), ins = t->getDeviceNames (true);
                if (! outs.contains (setup.outputDeviceName)) setup.outputDeviceName = outs.isEmpty() ? String() : outs[jmax (0, t->getDefaultDeviceIndex (false))];
                if (setup.inputDeviceName.isNotEmpty() && ! ins.contains (setup.inputDeviceName)) setup.inputDeviceName = {};
                if (setup.outputDeviceName.isEmpty()) { reply (false, "no hay dispositivos de salida del tipo " + type); return; }
            }
            const int inCh = req.getProperty ("inputChannels", 2), outCh = req.getProperty ("outputChannels", 2);
            setup.useDefaultInputChannels = false; setup.useDefaultOutputChannels = false;
            setup.inputChannels.clear(); setup.outputChannels.clear();
            if (setup.inputDeviceName.isNotEmpty()) setup.inputChannels.setRange (0, inCh, true);
            setup.outputChannels.setRange (0, outCh, true);
            deviceManager.removeAudioCallback (&e);
            const String err = deviceManager.setAudioDeviceSetup (setup, true);
            if (err.isNotEmpty() || deviceManager.getCurrentAudioDevice() == nullptr) { reply (false, err.isEmpty() ? String ("no se pudo abrir el dispositivo") : err); return; }
            {
                // los plugins ya creados pasan a la frecuencia y el buffer del dispositivo
                auto* d = deviceManager.getCurrentAudioDevice();
                std::lock_guard<std::mutex> g (instLock);
                for (auto& [k, in] : instances) if (in->sampleRate != d->getCurrentSampleRate() || in->blockSize < d->getCurrentBufferSizeSamples()) in->prepare (d->getCurrentSampleRate(), jmax (in->blockSize, d->getCurrentBufferSizeSamples()));
            }
            deviceManager.addAudioCallback (&e);
            if (! meterTimer)
            {
                meterTimer = std::make_unique<MeterTimer>();
                meterTimer->cb = [this] {
                    if (! engine) return;
                    if (recording) { const ScopedLock sl (recLock); if (recData.size() < 2) recData.resize (2); engine->drainCapture (recData[0], recData[1]); }
                    var o = engine->meters(); set (o, "event", "meters"); if (recording) { const ScopedLock sl (recLock); set (o, "recTotal", recData.empty() ? 0 : (int) recData[0].size()); } io::sendJson (o); };
                meterTimer->startTimerHz (30);
            }
            reply (true, deviceState (deviceManager));
        }
        else if (cmd == "engine.close")
        {
            meterTimer.reset();
            if (engine) deviceManager.removeAudioCallback (engine.get());
            deviceManager.closeAudioDevice();
            reply (true, true);
        }
        else if (cmd == "engine.state") reply (true, deviceState (deviceManager));
        else if (cmd == "engine.panel")
        {
            if (auto* d = deviceManager.getCurrentAudioDevice(); d && d->hasControlPanel()) { d->showControlPanel(); reply (true, deviceState (deviceManager)); }
            else reply (false, "este dispositivo no tiene panel de control");
        }
        else if (cmd == "engine.model") { ensureEngine().setModel (std::make_shared<pe::ModelM> (parseModel (req["model"]))); if (! req["id"].isVoid()) reply (true, true); }
        else if (cmd == "engine.ev") { ensureEngine().post (parseEvents (req["evs"], req.getProperty ("ts", 0.0))); if (! req["id"].isVoid()) reply (true, true); }
        else if (cmd == "engine.instrument")
        {
            String err; auto in = parseInstrument (req["instrument"], err);
            ensureEngine().addInstrument (in);
            auto o = obj(); set (o, "zones", (int) in->zones.size()); set (o, "warning", err);
            int64 bytes = 0; for (auto& [p, sd] : fileCache) bytes += (int64) sd->buf.getNumSamples() * sd->buf.getNumChannels() * 4;
            set (o, "cacheBytes", bytes);
            reply (true, o);
        }
        else if (cmd == "engine.monitor")
        {
            auto& e = ensureEngine(); e.monitorStrip = req.getProperty ("strip", 0); e.monitorInput = (bool) req["on"];
            if (req.hasProperty ("gain")) e.inGain = (float) (double) req["gain"];
            reply (true, true);
        }
        else if (cmd == "engine.record")
        {
            auto& e = ensureEngine();
            if ((bool) req["on"])
            {
                if (deviceManager.getCurrentAudioDevice() == nullptr || deviceManager.getCurrentAudioDevice()->getActiveInputChannels().isZero())
                { reply (false, "el dispositivo de audio no tiene ninguna entrada activa"); return; }
                { const ScopedLock sl (recLock); recData.assign (2, {}); }
                recording = true; e.startCapture();
                reply (true, (int64) e.frame.load());
            }
            else
            {
                e.capturing = false;
                std::vector<std::vector<float>> data;
                { const ScopedLock sl (recLock); if (recData.size() < 2) recData.resize (2); e.drainCapture (recData[0], recData[1]); data.swap (recData); }
                recording = false;
                const int keep = jlimit (1, 2, (int) req.getProperty ("channels", 2));
                data.resize ((size_t) keep);
                // los datos vuelven como muestra (tipo 4) con el id pedido
                const String sid = req["sid"].toString();
                const uint32 ch = (uint32) data.size(), frames = ch ? (uint32) data[0].size() : 0;
                MemoryOutputStream m;
                const auto utf = sid.toRawUTF8(); const uint32 il = (uint32) std::strlen (utf);
                m.writeInt ((int) il); m.write (utf, il); m.writeInt ((int) ch); m.writeInt ((int) frames); m.writeDouble (e.sampleRate);
                for (auto& c : data) m.write (c.data(), (size_t) frames * 4);
                io::writeFrame (4, m.getData(), m.getDataSize());
                auto o = obj(); set (o, "channels", (int) ch); set (o, "frames", (int) frames); set (o, "startFrame", (int64) e.capFirst.load()); set (o, "overflow", e.capOverflow.load()); set (o, "sampleRate", e.sampleRate);
                if (auto* d = deviceManager.getCurrentAudioDevice()) set (o, "latency", d->getInputLatencyInSamples() + d->getOutputLatencyInSamples());
                reply (true, o);
            }
        }
        else if (cmd == "engine.render") render (req, reply);
        else reply (false, "comando desconocido: " + cmd);
    }

    /** Render offline: un motor aparte (mismas muestras e instrumentos), más rápido que tiempo real. */
    template <typename Reply>
    void render (const var& req, Reply reply)
    {
        auto& live = ensureEngine();
        auto off = std::make_shared<pe::Engine> (&access);
        off->copyAssetsFrom (live);
        off->offline = true;
        const double sr = (double) req.getProperty ("sampleRate", 44100.0);
        const int64 frames = (int64) (double) req["frames"];
        const int rid = req.getProperty ("rid", 0);
        off->prepare (sr, 1024);
        off->setModel (std::make_shared<pe::ModelM> (parseModel (req["model"])));
        off->post (parseEvents (req["evs"]));
        if (auto* st = req["stems"].getArray()) for (auto& x : *st) off->stemIds.push_back ((int) x);
        // los plugins usados se preparan a la frecuencia del render (las instancias offline son propias del render)
        if (auto* pl = req["plugins"].getArray())
            for (auto& x : *pl) if (auto* in = find ((int) x)) in->prepare (sr, 1024);
        Thread::launch ([off, frames, rid, reply]
        {
            const int B = 1024; const int nst = (int) off->stemIds.size();
            std::vector<float> l (B), r (B);
            int64 done = 0; int lastPct = -1;
            while (done < frames)
            {
                const int n = (int) jmin ((int64) B, frames - done);
                off->process (l.data(), r.data(), n);
                MemoryOutputStream m;
                m.writeInt (rid); m.writeInt (2 + nst * 2); m.writeInt (n);
                m.write (l.data(), (size_t) n * 4); m.write (r.data(), (size_t) n * 4);
                for (int k = 0; k < nst; ++k) { m.write (off->stemL[(size_t) k].data(), (size_t) n * 4); m.write (off->stemR[(size_t) k].data(), (size_t) n * 4); }
                io::writeFrame (6, m.getData(), m.getDataSize());
                done += n;
                const int pct = (int) (100 * done / jmax ((int64) 1, frames));
                if (pct != lastPct) { lastPct = pct; auto o = obj(); set (o, "event", "renderProgress"); set (o, "rid", rid); set (o, "pct", pct); io::sendJson (o); }
            }
            auto o = obj(); set (o, "frames", (int64) frames); set (o, "channels", 2 + nst * 2);
            reply (true, o);
        });
    }

    Instance* find (int inst)
    {
        std::lock_guard<std::mutex> g (instLock);
        auto it = instances.find (inst);
        return it == instances.end() ? nullptr : it->second.get();
    }

    template <typename Reply>
    void scan (const var& req, Reply reply)
    {
        // rutas: las de la petición + las predeterminadas del sistema
        std::vector<std::pair<String, String>> jobs; // formato, archivo/identificador
        for (auto* fmt : formats.getFormats())
        {
            FileSearchPath paths = fmt->getDefaultLocationsToSearch();
            if (auto* extra = req["paths"].getArray())
                for (auto& p : *extra) if (File::isAbsolutePath (p.toString())) paths.add (File (p.toString()));
            StringArray seen;
            for (auto& f : fmt->searchPathsForPlugins (paths, true, false))
                if (! seen.contains (f)) { seen.add (f); jobs.push_back ({ fmt->getName(), f }); }
        }
        const String self = File::getSpecialLocation (File::currentExecutableFile).getFullPathName();
        Thread::launch ([jobs, self, reply]
        {
            Array<var> found, failed;
            int n = 0;
            for (auto& [fmt, file] : jobs)
            {
                auto pr = obj(); set (pr, "event", "scanProgress"); set (pr, "done", n++); set (pr, "total", (int) jobs.size()); set (pr, "file", file);
                io::sendJson (pr);
                ChildProcess cp;
                StringArray args { self, "--scan", fmt, file };
                if (! cp.start (args, ChildProcess::wantStdOut)) { failed.add (file); continue; }
                const String out = cp.readAllProcessOutput(); // el hijo escribe un array JSON
                cp.waitForProcessToFinish (30000);
                const var res = JSON::parse (out.fromFirstOccurrenceOf ("@@PULSAR@@", false, false));
                if (auto* arr = res.getArray(); arr != nullptr && ! arr->isEmpty()) for (auto& d : *arr) found.add (d);
                else failed.add (file);
            }
            auto o = obj(); set (o, "plugins", found); set (o, "failed", failed);
            reply (true, o);
        });
    }
};

//==============================================================================
// Modo escaneo: pulsar-host --scan <formato> <archivo>  → imprime @@PULSAR@@[descripciones]
static int runScanChild (const String& fmtName, const String& file)
{
    AudioPluginFormatManager fm; addFormats (fm);
    OwnedArray<PluginDescription> list;
    for (auto* f : fm.getFormats())
        if (f->getName() == fmtName) f->findAllTypesForFile (list, file);
    Array<var> arr;
    for (auto* d : list) arr.add (describe (*d));
    std::printf ("@@PULSAR@@%s\n", JSON::toString (var (arr), true).toRawUTF8());
    std::fflush (stdout);
    return 0;
}

//==============================================================================
class PulsarHostApp : public JUCEApplication, private Thread
{
public:
    PulsarHostApp() : Thread ("pulsar-host reader") {}
    const String getApplicationName() override { return "pulsar-host"; }
    const String getApplicationVersion() override { return JUCE_APPLICATION_VERSION_STRING; }
    bool moreThanOneInstanceAllowed() override { return true; }

    void initialise (const String&) override
    {
        auto args = getCommandLineParameterArray();
        if (args.size() >= 3 && args[0] == "--scan")
        {
            setApplicationReturnValue (runScanChild (args[1], args[2]));
            quit();
            return;
        }
       #if JUCE_WINDOWS
        _setmode (_fileno (stdin), _O_BINARY);
        _setmode (_fileno (stdout), _O_BINARY);
       #endif
        host = std::make_unique<Host>();
        startThread (Thread::Priority::highest);
        auto o = obj(); set (o, "event", "ready"); io::sendJson (o);
    }

    void shutdown() override
    {
        signalThreadShouldExit();
        if (host) host->shutdown();
        stopThread (200);
        host.reset();
    }

    void systemRequestedQuit() override { quit(); }
    void anotherInstanceStarted (const String&) override {}

private:
    std::unique_ptr<Host> host;

    void run() override
    {
        std::vector<uint8> buf;
        while (! threadShouldExit())
        {
            uint32 len = 0; uint8 type = 0;
            if (! io::readExact (&len, 4) || len == 0 || len > (64u << 20) || ! io::readExact (&type, 1)) break;
            buf.resize (len - 1);
            if (len > 1 && ! io::readExact (buf.data(), len - 1)) break;
            if (type == 2) host->handleAudio (buf.data(), buf.size());
            else if (type == 4) { auto copy = std::make_shared<std::vector<uint8>> (buf); MessageManager::callAsync ([this, copy] { if (host) host->handleSample (copy->data(), copy->size()); }); }
            else if (type == 1)
            {
                const var req = JSON::parse (String::fromUTF8 ((const char*) buf.data(), (int) buf.size()));
                if (host && host->fastEvents (req)) continue;
                // los comandos de control van al hilo de mensajes (crear plugins, ventanas, estado)
                MessageManager::callAsync ([this, req] { if (host) host->handleJson (req); });
            }
        }
        MessageManager::callAsync ([] { JUCEApplicationBase::quit(); }); // stdin cerrado: la app se cerró
    }
};

START_JUCE_APPLICATION (PulsarHostApp)
