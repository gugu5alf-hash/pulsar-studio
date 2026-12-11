# Componentes de terceros

| Componente | Uso | Licencia | Notas |
|---|---|---|---|
| JUCE 8.0.9 | motor nativo pulsar-host: audio (ASIO/WASAPI/CoreAudio/ALSA/JACK), MIDI, carga de VST3/AU, lectura FLAC/WAV/OGG/AIFF | AGPLv3 o comercial | se usa bajo AGPLv3 → toda la aplicación de escritorio se distribuye bajo AGPLv3 (ver LICENSE). Incluye dependencias propias (VST3 SDK MIT, AudioUnitSDK Apache 2.0, FLAC BSD, Ogg/Vorbis BSD, etc.; ver JUCE/LICENSE.md) |
| SDK de ASIO (Steinberg) | solo en la compilación de Windows con ASIO | GPLv3 (u otra licencia propia de Steinberg) | compatible con AGPLv3. Si no se compila con el SDK, Windows usa WASAPI (exclusivo y compartido) y DirectSound |
| Electron | contenedor de escritorio | MIT | incluye Chromium (BSD y otras, ver LICENSES.chromium.html dentro de la app) |
| React, React DOM | interfaz | MIT | |
| zustand, immer | estado de la interfaz | MIT | |
| wasm-media-encoders | exportación MP3 y OGG | MIT (envoltorio); LAME es LGPL 2.0+, libvorbis BSD | LAME se usa como módulo WebAssembly sin modificar |
| Compresor de Chromium (DynamicsCompressorKernel) | port a C++ en el motor nativo para que suene igual que la versión web | BSD 3 cláusulas (The Chromium Authors) | ver el comentario en native/pulsar-host/Source/Engine.h |
| Vite, TypeScript, electron-builder | herramientas de compilación (no se distribuyen) | MIT / Apache 2.0 | |
| Muestras de instrumentos | biblioteca integrada | dominio público, CC0, CC-BY 3.0, GeneralUser GS 2.0 | detalle por instrumento en INSTRUMENTOS.md |

Los instrumentos que el usuario importa (SFZ/SF2) conservan su licencia original; Pulsar Studio muestra
el copyright del SF2 cuando existe y avisa de que hay que comprobar que la licencia permite usarlo.

Los plugins VST3/AU de terceros no se distribuyen con Pulsar Studio; cada usuario los instala con su
propia licencia.
