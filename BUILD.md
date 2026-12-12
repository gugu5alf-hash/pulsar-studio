# Compilar Pulsar Studio e instaladores

Un solo código para todo:

* la interfaz React (`src/`, Vite → `dist/index.html`);
* el contenedor de escritorio Electron (`electron/`);
* el motor nativo `pulsar-host` en C++/JUCE (`native/`);
* la biblioteca de instrumentos (`instruments/`, generada con `tools/buildlib.ts`).

La versión web es la misma interfaz con el motor Web Audio. No hace falta compilar nada nativo para ella.

## Requisitos

| | Windows 11 | macOS 11+ | Linux (Ubuntu 22.04+/Debian 12+) |
|---|---|---|---|
| Node.js | 22 | 22 | 22 |
| Compilador C++17 | Visual Studio 2022 o 2026 (C++; probado con MSVC 14.52 en CI) | Xcode 15+ | GCC 11+ o Clang 14+ |
| CMake 3.22+ y Ninja | sí | sí (`brew install cmake ninja`) | sí |
| JUCE 8.0.9 | `native/JUCE` | `native/JUCE` | `native/JUCE` |
| Audio | WASAPI y DirectSound incluidos; ASIO con el SDK de Steinberg (GPLv3), parcheando JUCE 8.0.9 (abajo) | CoreAudio | ALSA (`libasound2-dev`); JACK opcional (`libjack-jackd2-dev`) |
| ffmpeg | solo para regenerar la biblioteca | igual | igual |

Requisitos para **usar** la app:

* **Windows 10/11 x64**: para ASIO, el driver ASIO de la interfaz.
* **macOS 11 o posterior**: un DMG para Apple Silicon (arm64) y otro para Intel (x64).
* **Linux x64**: con ALSA. JACK o PipeWire (`pipewire-jack`) son opcionales.
* **Espacio**: unos 700 MB instalada, con la biblioteca de instrumentos.

## Pasos

```bash
npm ci
git clone --depth 1 --branch 8.0.9 https://github.com/juce-framework/JUCE.git native/JUCE

# motor nativo (+ 2 plugins VST3 de prueba)
cmake -S native -B native/build -G Ninja -DCMAKE_BUILD_TYPE=Release -DJUCE_DIR=$PWD/native/JUCE
#   macOS: compilar en cada arquitectura (o -DCMAKE_OSX_ARCHITECTURES="arm64;x86_64" para Universal)
#   Windows con ASIO: añadir -DPULSAR_ASIO_SDK=C:/ruta/asiosdk y, con el SDK 2.3.5 o posterior
#   (el que Steinberg publica bajo GPLv3), antes: python tools/ci/patch-juce-asio.py native/JUCE
#   (JUCE 8.0.9 usa `long` donde el SDK nuevo usa ASIOInt32; JUCE 9 ya trae el mismo cambio)
cmake --build native/build
# copiar el binario a native/bin:
#   Linux: pulsar-host · Windows: pulsar-host.exe · macOS: pulsar-host.app (la carpeta entera)

# biblioteca de instrumentos (unos 230 MB; descarga unos 3 GB de fuentes libres)
tools/fetch-instrument-sources.sh ../libsrc
npx rolldown tools/buildlib.ts -o ../buildlib.mjs -p node
node ../buildlib.mjs ../libsrc instruments
# (buildlib ya nivela cada instrumento con tools/levels.ts: misma sonoridad y sin silencio inicial. Para nivelar
#  una biblioteca construida antes, sin volver a descargar nada: solo reescribe los instrument.json)
npx rolldown tools/relevel.ts -o ../relevel.mjs -p node && node ../relevel.mjs instruments

# texto completo de la licencia (obligatorio en lo que se distribuya)
curl -fsSL -o LICENSES/AGPL-3.0.txt https://www.gnu.org/licenses/agpl-3.0.txt

# instaladores (cada uno en su sistema)
npm run dist:linux   # release/PulsarStudio-<versión>-x86_64.AppImage y pulsar-studio_<versión>_amd64.deb
npm run dist:win     # release/PulsarStudio-Setup-<versión>.exe (NSIS) y PulsarStudio-Portable-<versión>.exe
npm run dist:mac -- --arm64   # release/PulsarStudio-<versión>-arm64.dmg (y .zip); --x64 para Intel
```

Desarrollo sin empaquetar: `npm run desktop`.

* Electron busca el motor en `PULSAR_HOST`, en `resources/native` (app instalada) y en `native/bin`.
* Busca la biblioteca en `PULSAR_LIB`, en `resources/instruments` y en `instruments/`.

## GitHub Actions

`.github/workflows/desktop.yml` hace todo lo anterior, con un trabajo por sistema: `windows-x64`
(windows-2025), `macos-arm64` (macos-15), `macos-x64` (macos-15-intel) y `linux-x64` (ubuntu-24.04).

* Construye la biblioteca de instrumentos una vez (se guarda en caché).
* Compila el motor y los plugins de prueba (VST3; también AU en macOS, validados con `auval`).
* Instala una tarjeta de sonido virtual (VB-CABLE en Windows, Background Music en macOS, JACK dummy en
  Linux), FlexASIO en Windows y un puerto MIDI virtual en macOS, para probar audio, grabación y MIDI reales.
* Ejecuta las pruebas, genera los instaladores, los instala, abre la app instalada y la vuelve a probar.
* Sube cada sistema como un artefacto aparte (`pulsar-studio-<sistema>`), con los instaladores y la
  carpeta `informes/`.
* Se lanza a mano (Actions → escritorio → Run workflow, eligiendo los sistemas) o al crear una etiqueta `v*`.

Minutos: en un repositorio privado, macOS gasta 10 minutos de la cuota por minuto real y Windows 2. Una
ejecución completa son unos 30–40 minutos de máquina por sistema. En un repositorio público no hay límite.

Opcional, en *Settings → Secrets and variables → Actions*:

* `ASIO_SDK_URL` (variable): otro enlace al zip del SDK de ASIO. Sin ella se usa https://www.steinberg.net/asiosdk; si la descarga falla, Windows se compila sin ASIO (con WASAPI y DirectSound) y el registro lo avisa.
* `CSC_LINK` y `CSC_KEY_PASSWORD` (secretos): certificado de firma de código. En Windows es un .pfx; en macOS, el "Developer ID Application" exportado como .p12.
* `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD` y `APPLE_TEAM_ID` (secretos): notarización en macOS.

Sin certificados los instaladores salen **sin firmar**:

* Windows SmartScreen avisa al abrirlos.
* macOS Gatekeeper pide abrirlos con clic derecho → Abrir.

## Antes de publicar

* Cambiar `homepage` y `author` en `package.json` y `maintainer` en `electron-builder.yml`: ahora tienen direcciones de ejemplo `.invalid`.
* Incluir `LICENSES/AGPL-3.0.txt` (lo descarga el CI) y publicar el código fuente junto a los binarios (AGPLv3, por JUCE).
* Revisar `LICENSES/INSTRUMENTOS.md`: las muestras CC-BY exigen atribución, y GeneralUser GS tiene una advertencia sobre el origen de algunas muestras.
