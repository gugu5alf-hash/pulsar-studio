# Plugins VST3 (y AudioUnit en macOS) mínimos para comprobar el host de verdad (no forman parte de la app).
if(APPLE)
  set(_formats VST3 AU)
else()
  set(_formats VST3)
endif()
foreach(kind Gain Synth)
  if(kind STREQUAL "Synth")
    set(_synth TRUE)
    set(_code Pts2)
  else()
    set(_synth FALSE)
    set(_code Ptg2)
  endif()
  juce_add_plugin(PulsarTest${kind}
    COMPANY_NAME "Pulsar Studio Tests"
    PLUGIN_MANUFACTURER_CODE Plsr
    PLUGIN_CODE ${_code}
    FORMATS ${_formats}
    PRODUCT_NAME "Pulsar Test ${kind}"
    IS_SYNTH ${_synth}
    NEEDS_MIDI_INPUT ${_synth}
    VST3_CATEGORIES $<IF:$<BOOL:${_synth}>,Instrument,Fx>
    COPY_PLUGIN_AFTER_BUILD FALSE)
  target_sources(PulsarTest${kind} PRIVATE Source/TestPlugins.cpp)
  target_compile_definitions(PulsarTest${kind} PUBLIC PULSAR_TEST_SYNTH=$<IF:$<BOOL:${_synth}>,1,0> JUCE_WEB_BROWSER=0 JUCE_USE_CURL=0 JUCE_VST3_CAN_REPLACE_VST2=0)
  target_link_libraries(PulsarTest${kind} PRIVATE juce::juce_audio_utils juce::juce_recommended_config_flags)
endforeach()
