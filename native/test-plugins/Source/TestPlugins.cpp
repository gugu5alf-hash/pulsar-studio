// Plugins de prueba: "Pulsar Test Gain" (efecto: ganancia en dB + invertir fase) y
// "Pulsar Test Synth" (instrumento: seno por nota MIDI con nivel y afinación).
#include <juce_audio_utils/juce_audio_utils.h>
using namespace juce;

class TestProcessor : public AudioProcessor
{
public:
    TestProcessor()
        : AudioProcessor (BusesProperties()
                         #if ! PULSAR_TEST_SYNTH
                          .withInput ("In", AudioChannelSet::stereo(), true)
                         #endif
                          .withOutput ("Out", AudioChannelSet::stereo(), true))
    {
       #if PULSAR_TEST_SYNTH
        addParameter (level = new AudioParameterFloat ({ "level", 1 }, "Level", 0.0f, 1.0f, 0.5f));
        addParameter (detune = new AudioParameterFloat ({ "detune", 1 }, "Detune", -12.0f, 12.0f, 0.0f));
       #else
        addParameter (gainDb = new AudioParameterFloat ({ "gain", 1 }, "Gain", -24.0f, 24.0f, 0.0f));
        addParameter (invert = new AudioParameterBool ({ "invert", 1 }, "Invert", false));
       #endif
    }
    const String getName() const override { return PULSAR_TEST_SYNTH ? "Pulsar Test Synth" : "Pulsar Test Gain"; }
    bool acceptsMidi() const override { return PULSAR_TEST_SYNTH; }
    bool producesMidi() const override { return false; }
    double getTailLengthSeconds() const override { return 0; }
    int getNumPrograms() override { return 1; }
    int getCurrentProgram() override { return 0; }
    void setCurrentProgram (int) override {}
    const String getProgramName (int) override { return "Default"; }
    void changeProgramName (int, const String&) override {}
    bool hasEditor() const override { return true; }
    AudioProcessorEditor* createEditor() override { return new GenericAudioProcessorEditor (*this); }
    bool isBusesLayoutSupported (const BusesLayout& l) const override { return l.getMainOutputChannelSet() == AudioChannelSet::stereo(); }

    void prepareToPlay (double sr, int) override { sampleRate = sr; }
    void releaseResources() override {}

    void processBlock (AudioBuffer<float>& b, MidiBuffer& midi) override
    {
       #if PULSAR_TEST_SYNTH
        b.clear();
        int pos = 0;
        auto render = [&] (int upTo)
        {
            if (note < 0) { pos = upTo; return; }
            const double f = 440.0 * std::pow (2.0, (note - 69 + detune->get() + bend) / 12.0);
            for (; pos < upTo; ++pos)
            {
                const float s = (float) std::sin (phase) * level->get() * vel;
                phase += MathConstants<double>::twoPi * f / sampleRate;
                for (int c = 0; c < b.getNumChannels(); ++c) b.setSample (c, pos, s);
            }
        };
        for (const auto m : midi)
        {
            render (m.samplePosition);
            const auto msg = m.getMessage();
            if (msg.isNoteOn()) { note = msg.getNoteNumber(); vel = msg.getFloatVelocity(); }
            else if (msg.isNoteOff() && msg.getNoteNumber() == note) note = -1;
            else if (msg.isPitchWheel()) bend = 2.0 * (msg.getPitchWheelValue() - 8192) / 8192.0; // rango ±2 semitonos
        }
        render (b.getNumSamples());
       #else
        juce::ignoreUnused (midi);
        const float g = Decibels::decibelsToGain (gainDb->get()) * (invert->get() ? -1.0f : 1.0f);
        b.applyGain (g);
       #endif
    }

    void getStateInformation (MemoryBlock& dest) override
    {
        MemoryOutputStream s (dest, false);
        for (auto* p : getParameters()) s.writeFloat (p->getValue());
    }
    void setStateInformation (const void* data, int size) override
    {
        MemoryInputStream s (data, (size_t) size, false);
        for (auto* p : getParameters()) if (! s.isExhausted()) p->setValueNotifyingHost (s.readFloat());
    }

private:
   #if PULSAR_TEST_SYNTH
    AudioParameterFloat* level = nullptr; AudioParameterFloat* detune = nullptr;
    int note = -1; float vel = 0; double phase = 0, bend = 0;
   #else
    AudioParameterFloat* gainDb = nullptr; AudioParameterBool* invert = nullptr;
   #endif
    double sampleRate = 44100;
};

AudioProcessor* JUCE_CALLTYPE createPluginFilter() { return new TestProcessor(); }
