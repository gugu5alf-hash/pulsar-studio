juce_add_gui_app(PulsarHost PRODUCT_NAME "pulsar-host" COMPANY_NAME "Pulsar Studio")
target_sources(PulsarHost PRIVATE Source/Main.cpp)
target_compile_definitions(PulsarHost PRIVATE
  JUCE_PLUGINHOST_VST3=1
  JUCE_PLUGINHOST_AU=1
  JUCE_PLUGINHOST_LADSPA=0
  JUCE_PLUGINHOST_LV2=0
  JUCE_WEB_BROWSER=0
  JUCE_USE_CURL=0
  JUCE_APPLICATION_NAME_STRING="$<TARGET_PROPERTY:PulsarHost,JUCE_PRODUCT_NAME>"
  JUCE_APPLICATION_VERSION_STRING="$<TARGET_PROPERTY:PulsarHost,JUCE_VERSION>")
# Backends de audio por sistema: WASAPI (compartido/exclusivo/baja latencia) y DirectSound vienen activados en
# Windows; ASIO necesita el SDK de Steinberg (GPLv3 o licencia propia): -DPULSAR_ASIO_SDK=/ruta/asiosdk
if(WIN32 AND PULSAR_ASIO_SDK)
  target_compile_definitions(PulsarHost PRIVATE JUCE_ASIO=1)
  target_include_directories(PulsarHost PRIVATE "${PULSAR_ASIO_SDK}/common")
endif()
if(UNIX AND NOT APPLE)
  find_package(PkgConfig)
  if(PKG_CONFIG_FOUND)
    pkg_check_modules(JACK jack)
  endif()
  if(JACK_FOUND)
    target_compile_definitions(PulsarHost PRIVATE JUCE_JACK=1 "JUCE_JACK_CLIENT_NAME=\"PulsarStudio\"")
  endif()
  target_compile_definitions(PulsarHost PRIVATE JUCE_ALSA=1)
endif()
target_link_libraries(PulsarHost PRIVATE
  juce::juce_audio_utils juce::juce_audio_processors juce::juce_dsp
  juce::juce_recommended_config_flags juce::juce_recommended_warning_flags)
