# Pulsar Studio

DAW de escritorio basada en patrones, inspirada en el flujo de trabajo de FL Studio
(Channel Rack → Piano Roll → Playlist → Mixer). Todo el código, los gráficos, los
sonidos y los nombres son originales: los samples de batería se sintetizan al arrancar.

## Instalar (escritorio)

Los instaladores los genera GitHub Actions (Actions → escritorio → artefacto de cada sistema). Van **sin
firmar**: Windows y macOS muestran un aviso de seguridad la primera vez (ver `DISTRIBUCION.md`).

| Sistema | Archivo | Cómo |
|---|---|---|
| Windows 10/11 x64 | `PulsarStudio-Setup-<versión>.exe` | doble clic; si SmartScreen avisa: "Más información" → "Ejecutar de todas formas". Queda en el menú Inicio. También hay una versión portable `PulsarStudio-Portable-<versión>.exe` |
| macOS Apple Silicon | `PulsarStudio-<versión>-arm64.dmg` | arrastrar a Aplicaciones; la primera vez, clic derecho → Abrir |
| macOS Intel | `PulsarStudio-<versión>-x64.dmg` | igual |
| Linux x64 | `pulsar-studio_<versión>_amd64.deb` o `PulsarStudio-<versión>-x86_64.AppImage` | `sudo apt install ./pulsar-studio_*.deb`, o dar permiso de ejecución al AppImage |

Qué se ha probado en cada sistema y con qué: `PRUEBAS.md` y `COMPATIBILIDAD.md`.

## Cómo ejecutarla (desarrollo)

| Forma | Comando |
|---|---|
| Sin instalar nada | Abrir `PulsarStudio.html` con doble clic en Chrome o Edge |
| Desarrollo (recarga en caliente) | `npm install` y luego `npm run dev` |
| Compilar | `npm run build` → `dist/index.html` (un único archivo autocontenido) |
| Aplicación de escritorio (Electron) | `npm install` · `npm run desktop` |
| Escritorio con plugins VST3/AU | compilar `pulsar-host` (abajo) y luego `npm run desktop` |

Requiere Node 18+ para compilar. Navegador recomendado: Chrome/Edge (Web Audio, Web MIDI, File System Access).

La versión web (`PulsarStudio.html`) tiene todo salvo los plugins nativos: el navegador no puede cargar
VST3/AU, y la app lo dice en vez de fingirlo. Los proyectos que usan plugins se abren igual en la web
(los plugins quedan guardados, sin sonar) y se pueden exportar desde la app de escritorio.

### Compilar el host de plugins (`pulsar-host`)

Necesita CMake 3.22+, un compilador C++17 y [JUCE 8](https://github.com/juce-framework/JUCE)
(probado con 8.0.9; para ASIO con el SDK 2.3.5 o posterior hay que aplicar `tools/ci/patch-juce-asio.py`,
ver `BUILD.md`). En Linux además los paquetes de desarrollo de ALSA, X11, Freetype y WebKitGTK/GTK3
que pide JUCE.

```
git clone --depth 1 --branch 8.0.9 https://github.com/juce-framework/JUCE.git native/JUCE
cmake -S native -B native/build -G Ninja -DCMAKE_BUILD_TYPE=Release
cmake --build native/build --target PulsarHost
```

Electron busca el binario en `PULSAR_HOST` (variable de entorno), en los recursos de la app empaquetada,
en `native/bin/` y en `native/build/`. Copia el ejecutable a `native/bin/pulsar-host` (`.exe` en Windows).
`PULSAR_TEST_PLUGINS=ON` (por defecto) compila también dos plugins VST3 de prueba
("Pulsar Test Gain" y "Pulsar Test Synth") que usan las pruebas automáticas.

**Licencia de JUCE**: JUCE se distribuye con licencia AGPLv3 o con licencia comercial. Si distribuyes
`pulsar-host` compilado tienes que cumplir una de las dos (publicar el código bajo AGPLv3 o tener
licencia comercial de JUCE). El codificador MP3 (LAME, vía `wasm-media-encoders`) es LGPL.

## Arquitectura

```
src/
  state/      Estado global (zustand + immer), modelo del proyecto, deshacer/rehacer,
              acciones de alto nivel, presets de sintetizador y de efectos, proyecto demo
  audio/      Motor de audio: planificador con look-ahead (engine.ts), grafo canal→mixer→master
              (graph.ts), secuenciación de patrones/clips (sequence.ts), efectos (effects.ts),
              parámetros automatizables (params.ts), samples incorporados (samples.ts),
              render offline (render.ts), codificación WAV/MP3/OGG (encode.ts), mapa de tempo y
              compás (tempo.ts), grabación (recorder.ts), time-stretch con phase vocoder en un worker
              (vocoder.ts, stretch.ts)
  midi/       Entrada MIDI de hardware (Web MIDI): tocar, grabar, aprender controles (MIDI learn)
  native/     Puente con pulsar-host: navegador de plugins, instancias, parámetros, puente de audio
  project/    Guardar/abrir archivos, biblioteca local (IndexedDB), autoguardado, importación de audio
  ui/         Interfaz: barra superior, Browser, ventanas flotantes (Channel Rack, Playlist,
              Piano Roll, Mixer, instrumentos, efectos, automatización, exportar, preferencias,
              historial, atajos), controles (knobs, faders), menús contextuales, atajos de teclado
electron/     Envoltorio de escritorio; arranca pulsar-host y comunica la página con él
native/       Código C++ (JUCE): pulsar-host y plugins de prueba
```

* El proyecto es un objeto JSON serializable; cada cambio pasa por `mutate()` y queda en el historial.
* El motor lee el estado al planificar (cada 25 ms, ventana configurable) y sincroniza el grafo de
  audio con el proyecto en cada cambio, sin reconstruir lo que no cambió.
* Exportar usa exactamente el mismo grafo con `OfflineAudioContext`, así que lo que se oye es lo que se exporta.
* Los proyectos llevan versión; `project/migrate.ts` actualiza los antiguos al abrirlos (los de la
  primera versión se abren sin cambios audibles).

### Plugins nativos

`pulsar-host` es un proceso aparte (si un plugin se cuelga no tumba la DAW). El escaneo de cada
plugin se hace en un proceso hijo, así que un plugin defectuoso sólo se marca como fallido.
El audio va por un puente: un AudioWorklet junta bloques, el proceso principal de Electron los pasa
al host por stdin/stdout (binario) y la respuesta se reproduce unos bloques después.

* (Versión web/puente antiguo) En vivo el puente añade 256×4 = 1024 muestras (~23 ms a 44.1 kHz).
  En escritorio, con el motor nativo JUCE, el audio no pasa por el puente: las notas en vivo llegan
  al motor en ~1 ms y la latencia total medida es la del búfer del dispositivo (5 ms con JACK a 64
  muestras, ~20 ms a 256; se muestra en Preferencias). En los instrumentos se
  compensa adelantando las notas (suenan en su sitio); en los efectos, el mixer retrasa el resto de
  pistas lo necesario (compensación de latencia, PDC), contando también la latencia propia del plugin
  y el enrutado por buses.
* Al exportar, el render se pausa cada 4096 muestras hasta tener todas las respuestas del host,
  así que el resultado es exacto (alineado a la muestra) y repetible. Se usan instancias aparte con
  el estado actual, sin tocar las que están sonando.

## Qué funciona

* **Transporte**: play/pausa/stop, modo PAT/SONG, BPM (arrastrar, rueda, escribir, tap), compás,
  metrónomo, posición en compás:tiempo:step o minutos, bucle de sección, grabación de notas.
* **Channel Rack**: canales Sampler y Tri-Synth, steps con velocidad, pintar arrastrando, longitud
  4–64 steps, swing, mute/solo, volumen/paneo, pista de mixer, clonar/eliminar/renombrar/color,
  rellenar y desplazar steps, vista previa del piano roll en la fila.
* **Piano Roll**: lápiz, pincel, selección, cortar y borrar; mover, redimensionar, selección múltiple,
  copiar/cortar/pegar/duplicar, transponer, cuantizar, legato, humanizar, carril de velocity,
  snap (1/6 step … compás), sellos de acordes, escalas resaltadas (y el lápiz se ajusta a ellas),
  notas fantasma, zoom horizontal y vertical. Carril inferior (selector VEL / BEND) de **velocity** o de **pitch bend del patrón**
  (se dibuja sobre la rejilla; solo suena en ese patrón y al acabar el canal vuelve a su bend).
* **Playlist**: pistas, clips de patrón, audio y automatización; colocar, pintar, mover, duplicar,
  recortar por ambos bordes, cortar, silenciar, borrar; marcadores de sección; zoom; seguir el cabezal.
* **Patrones**: nuevo (F4), clonar, renombrar (F2) y eliminar desde el botón «Borrar» de la barra
  superior, el menú PATRONES o con clic derecho en el selector de patrones, en la lista PATTERNS del
  Playlist o en un clip; si el patrón tiene clips en el Playlist pide confirmación (Ctrl+Z lo deshace).
* **Automatización**: clic derecho en cualquier knob/fader → "Crear clip de automatización"; editor de
  puntos con formas (rampas, LFO); se reproduce y se exporta.
* **Mixer**: 16 inserts + master, faders, paneo, ganancia, mute/solo, medidores estéreo con pico,
  indicador de clipping, enrutamiento entre pistas (sin bucles), 8 slots de efectos por pista.
* **Efectos reales**: EQ paramétrico de 3 bandas, reverb por convolución, delay sincronizado (ping-pong),
  compresor con medidor de reducción, distorsión (soft/hard/fold), filtro LP/HP/BP/notch 12/24 dB.
* **Browser**: Drums (Kicks, Snares, Claps, Hi-hats, Percussion), Samples, Instruments, Presets,
  Projects, samples importados; previsualizar, forma de onda, arrastrar al Channel Rack/Playlist/Mixer.
* **Proyectos**: nuevo, abrir, guardar, guardar como (`.pulsar.json` con los samples incrustados),
  biblioteca local, autoguardado y restauración de sesión, importar WAV/MP3/OGG/FLAC.
* **MIDI de hardware**: selección de entradas, tocar el canal seleccionado con velocity, pedal de
  sustain, grabar notas en el piano roll, MIDI learn de knobs/faders, monitor de mensajes,
  pitch bend real con rango configurable por canal (±1–24 semitonos).
* **Teclado de piano en pantalla** (Alt+K) y teclado del PC (Z S X D C V G B H N J M / Q 2 W 3 E R 5
  T 6 Y 7 U): ratón con glissando, multitáctil, acordes (Shift fija notas), nombres de notas, octava,
  velocity, sustain, rueda de pitch bend (fija por defecto: se queda donde la sueltas; botón «Retorno» para que vuelva al centro; clic derecho o doble clic la centra; también con el dedo), 37–88
  teclas. Ambos teclados y el MIDI tocan el mismo instrumento del canal seleccionado (no hay un
  instrumento aparte) y graban en el piano roll.
* **Detector de acordes**: el nombre del acorde que suena (C, Am7, G7/B, Dsus4, Cmaj9…, con su nombre en
  español y las notas) en la barra superior y en el teclado en pantalla, desde el teclado del PC, el
  teclado en pantalla o el MIDI.
* **Instrumentos multisample**: 28 instrumentos (pianos, guitarras, bajos, cuerdas, vientos, synths)
  hechos de grabaciones reales con capas de velocity, envolventes y filtro; importar SF2 y SFZ
  propios (ver `LICENSES/INSTRUMENTOS.md`).
* **Grabación de audio**: entrada mono/estéreo, cuenta atrás, monitorización por la pista del mixer,
  punch-in/out, varias tomas; cada toma queda como clip de audio en la Playlist.
* **Tempo y compás**: carril de tempo en la Playlist (puntos instantáneos o rampas), cambios de compás
  desde la regla; la reproducción, la rejilla, el snap y la exportación siguen el mapa.
* **Time-stretch**: phase vocoder con bloqueo de fase; cambiar duración y tono por separado, seguir el
  tempo del proyecto, Ctrl+arrastrar el borde de un clip de audio para estirarlo.
* **Exportar**: canción, patrón, bucle o sección entre marcadores; WAV 16/24/32 bits, MP3 (CBR o VBR),
  OGG Vorbis; 44.1–96 kHz; cola, normalización; stems por pista (selección, master incluido,
  sueltos o en ZIP, todos de la misma duración).
* **Plugins VST3 / AU** (sólo escritorio): escaneo de carpetas estándar y propias, navegador de
  plugins, instrumentos en el Channel Rack y efectos en el mixer, ventana del editor del plugin
  (o editor genérico si no tiene), lista de parámetros, automatización de parámetros, guardado y
  recuperación del estado dentro del proyecto, compensación de latencia.

### Qué está verificado y qué no

* Con los plugins de prueba del repositorio (VST3 en Windows, macOS y Linux; AudioUnit en macOS, validados
  con `auval`): escaneo, instrumento y efecto, sonido correcto, automatización, estado tras guardar y
  reabrir, exportación y editor gráfico. Probado en las máquinas de GitHub Actions y en Linux.
* **No verificado**: plugins comerciales de terceros, e interfaces de audio y teclados MIDI físicos. Detalle
  en `PRUEBAS.md`.

## Qué falta / próximos pasos

* Probar con hardware real: Windows 11 de escritorio con una interfaz ASIO/WASAPI, un Mac con su interfaz,
  teclados MIDI físicos y plugins comerciales (ver `PRUEBAS.md`, "Lo que falta verificar").
* Firmar los instaladores (no hay certificados): Windows SmartScreen y macOS Gatekeeper avisarán. Cómo
  quitar el aviso: `DISTRIBUCION.md`.
* Plugins: salida MIDI de plugins, plugins con varias salidas (multi-out) y sidechain.
* La versión web sigue con la latencia del navegador; para tocar en vivo usa la de escritorio.
