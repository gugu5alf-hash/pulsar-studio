# Matriz de validación de Pulsar Studio (etapa 4)

## Cómo leer las tablas

Cada función se clasifica en cuatro niveles, de menos a más:

1. **Compilado**: el código se compiló para ese sistema.
2. **Prueba automática**: una prueba ejecutó la app y comprobó el resultado (sonido, frecuencia, archivos), sin
   dispositivos de audio.
3. **Dispositivo virtual**: la prueba pasó el audio o el MIDI por el controlador real del sistema (WASAPI,
   CoreAudio, CoreMIDI…) usando una tarjeta o un puerto **virtual**: VB-CABLE en Windows, Background Music en
   macOS, JACK "dummy" en Linux, FlexASIO para ASIO, python-rtmidi para MIDI.
4. **Hardware real**: verificado con una interfaz de audio, un teclado MIDI o un plugin comercial reales.

**Nada de esta etapa llega al nivel 4.** No he tenido acceso a interfaces de audio, controladores MIDI físicos,
plugins comerciales ni a un PC con Windows 11 de escritorio.

## Dónde se ha probado

Todo lo de Windows y macOS se ejecutó en las máquinas de GitHub Actions (`.github/workflows/desktop.yml`,
repositorio privado `gugu5alf-hash/pulsar-studio`). Cada sistema es un trabajo aparte que compila, prueba, crea
el instalador, lo instala y vuelve a probar la app instalada. Los informes de cada ejecución van en el artefacto
`pulsar-studio-<sistema>` (carpeta `informes/`).

| Sistema | Máquina | Notas |
|---|---|---|
| Windows x64 | `windows-2025`: Windows Server 2025, el mismo núcleo que Windows 11 24H2 (la app lo identifica como "Windows 11") | **no es Windows 11 de escritorio**; MSVC 14.52 (Visual Studio 2026) |
| macOS Apple Silicon | `macos-15`: macOS 15.8, arm64 | |
| macOS Intel | `macos-15-intel`: macOS 15, x86-64 | |
| Linux x64 | `ubuntu-24.04` y el contenedor de desarrollo | |

## Resultado por sistema

Resumen (detalle en `COMPATIBILIDAD.md`):

| Sistema | Compila | Pruebas automáticas | Audio con dispositivo virtual | MIDI con puerto virtual | Instalador instalado y probado | Hardware real |
|---|---|---|---|---|---|---|
| Windows x64 | sí | sí (motor, VST3, 28 instrumentos, integración) | WASAPI compartido, exclusivo y baja latencia, DirectSound, ASIO (FlexASIO); grabación WASAPI | **no** (sin puertos en la máquina) | sí: EXE, menú Inicio, app instalada, desinstalación | **no** |
| macOS Apple Silicon | sí | sí (+ AudioUnit con `auval`) | CoreAudio; grabación | sí, CoreMIDI | sí: DMG → Aplicaciones | **no** |
| macOS Intel | sí | sí (+ AudioUnit con `auval`) | CoreAudio; grabación | sí, CoreMIDI | sí: DMG → Aplicaciones | **no** |
| Linux x64 | sí | sí | JACK; grabación | **no** | sí: .deb (AppImage en la etapa 3) | **no** |
| Web | sí | sí (15 pruebas, etapa 3) | — | — | — | **no** |

## Pruebas que se ejecutan en cada sistema

| Prueba | Qué comprueba |
|---|---|
| `tests/native/proto.cjs` | el motor nativo sin Electron: arranque, tipos de dispositivo, escaneo de plugins, audio por el protocolo, parámetros, estado, editor |
| `tests/native/plat.mjs` (app de desarrollo y app **instalada**) | motor nativo; cada tipo de dispositivo de audio se abre y una nota en vivo llega a la salida (avanza el reloj del dispositivo y hay señal); grabación de la propia salida por un bucle; MIDI desde un puerto virtual del sistema; plugins de prueba VST3 (y AU en macOS): tono de 440 Hz, automatización de un parámetro (+6 dB medidos), guardar y reabrir con el estado (correlación 1), exportar WAV y abrir/cerrar el editor gráfico; instrumento de la biblioteca: motor nativo = web |
| `tests/native/e11.mjs` | los 28 instrumentos: export del motor nativo = export web (correlación ≥ 0,99999) |
| `tests/native/e13.mjs` | instrumentos con Piano Roll, mixer, automatización y pitch bend; aviso de instrumento que falta |
| `auval` (macOS) | validación oficial de Apple de los dos plugins AudioUnit de prueba |
| Instalación | Windows: instalador EXE en modo silencioso, acceso del menú Inicio, motor y biblioteca dentro, desinstalación. macOS: montar el DMG y copiar la app a /Applications. Linux: instalar el .deb con apt |

## Por función (etapa 3, contenedor Linux con JACK dummy)

| Función | Prueba | Resultado |
|---|---|---|
| Reproducción en vivo por el motor nativo | e7, e8 | 440 Hz exactos; 0 cortes; CPU ~7–30 % |
| Exportación nativa = exportación web | e7, e8 | demo completa: correlación 1.0 y diferencia mediana 0 dB; el motor nativo es 2,4 veces más rápido |
| Efectos (EQ, reverb, delay, compresor, distorsión, filtro) nativo = web | e8, e13 | correlación 1.0 por efecto. Corregido: al empezar el render los parámetros ya no se deslizan desde su valor inicial |
| Plugins VST3 (los de prueba, compilados con JUCE) en vivo y al exportar | e8, proto | pico y frecuencia idénticos en vivo y exportando; escaneo, parámetros, estado y editor (el editor no se abre en el contenedor porque no hay pantalla) |
| Grabación de audio con el motor nativo | e9 | toma alineada a ±20 muestras con la latencia de bucle real |
| Selector de dispositivo, frecuencia y búfer; estado de latencia y cortes | e10 | JACK 48 kHz, búfer 256 → "salida ≈ 16 ms" |
| Latencia de una nota MIDI en vivo, **medida por el motor** | e14 | búfer 64: ~1 ms hasta el bloque y ~5 ms hasta la salida; búfer 256: ~3 ms y ~19 ms. La cifra se ve en Preferencias |
| Pitch bend real con rango configurable (sintes, sampler, instrumentos, plugins) | e13, e14, kbd1 | rueda y MIDI. Nativo = web también con el bend automatizado (antes el motor nativo lo aplicaba por bloque y sonaba distinto) |
| 28 instrumentos multisample: afinación | inst1 | 28/28: lo que suena coincide con la muestra transpuesta, con un error de ±0,3 semitonos o menos |
| 28 instrumentos: motor nativo = web | e11 | 28/28 con correlación ≥ 0,99999 |
| Importar SFZ y SF2 (web) | imp1 | diálogos reales; afinación; se conserva al recargar; se puede borrar |
| Importar SFZ y SF2 (escritorio) | e12 | archivos en la carpeta del usuario; nativo = web; se conserva al reiniciar; se puede borrar |
| Instrumentos con Piano Roll, mixer (inserto con efecto), automatización de volumen y pitch bend | e13 | nativo = web (correlación 1.0); al silenciar el inserto, el canal se apaga |
| Proyecto con un instrumento que falta | e13 | aviso; el resto del proyecto suena; el canal se conserva |
| Teclado en pantalla + QWERTY + MIDI sobre el mismo instrumento | kbd1 (web), e14 (nativo) | 11/11: ratón, glissando, acordes, polifonía, octava, nombres de nota, velocity, sustain, bend y grabación en el Piano Roll |
| App empaquetada sin carpeta de desarrollo | e15 | el motor y la biblioteca se cargan desde `resources/`; suena; nativo = web |
| Regresión de la versión web | t1–t8, r1, pb1, dl, m1 | ver el informe de la entrega |

## Corrección de notas colgadas (2026-12-12, contenedor Linux: Chromium y app de escritorio con JACK dummy)

Fallos que se reprodujeron con estas pruebas antes de corregirlos, y que ahora pasan en los dos motores (web y nativo):

| Fallo | Prueba | Antes | Ahora |
|---|---|---|---|
| Piano Roll: una nota borrada, acortada o movida mientras suena seguía sonando hasta su final original | pr1 | sonaba (web y nativo) | se corta al momento (con el release natural del instrumento) |
| Piano Roll: tras muchas ediciones seguidas y borrar todo, quedaban notas sonando | pr1 | sonaba | silencio; una nota nueva suena |
| Instrumentos multisample: al soltar una tecla o la previsualización la nota seguía hasta 30 s | pr1, inst2 | colgada (web y nativo) | se suelta al soltar la tecla |
| App de escritorio: después de 30 s con el motor en marcha, ninguna nota del teclado (QWERTY, en pantalla, MIDI) ni del Piano Roll se podía soltar; se acumulaban y se mezclaban con el instrumento siguiente ("suena como otro") | inst2 | cuerdas sonando al tocar el piano | cada canal calla al soltar |
| Playlist: borrar, mover o silenciar un clip mientras suena no cortaba sus notas | pl1 | sonaba (web y nativo) | se cortan |

Comprobado también: el mismo patrón puesto dos veces seguidas en la Playlist suena en los dos clips, y al borrar todos los clips y volver a reproducir no suena nada (pl1, sintetizador, cuerdas y piano eléctrico). En **modo patrón** (PAT) el transporte toca el patrón seleccionado aunque no esté en la Playlist, igual que antes; la Playlist solo suena en **modo canción** (SONG).

Cómo repetirlas: con `dist` servido en el puerto 8765, `node tests/pr1.mjs` (y pl1, inst2) usa el motor web; `MOTOR=nativo DAW_DIR=$PWD node tests/pr1.mjs` usa la app de escritorio con el motor nativo en el primer dispositivo de audio con salidas.

## Puntos reportados en Windows 11 (2026-12-12, contenedor Linux: Chromium y app de escritorio con JACK dummy)

| Punto | Causa encontrada | Cambio | Prueba | Resultado |
|---|---|---|---|---|
| No se sabía cómo borrar un patrón | solo estaba en el menú PATRONES | botón «Borrar» junto a Clonar/Nombre y clic derecho (selector de patrones, lista PATTERNS del Playlist, clip de patrón); pide confirmación si tiene clips; Ctrl+Z lo deshace | fix1 | 7 de 7 |
| La rueda de pitch bend vuelve a +0.0 st | la rueda en pantalla siempre volvía al centro al soltar (como una rueda real) | botón **Retorno / Fijo** bajo la rueda (se recuerda); doble clic la centra; al cambiar de canal con la rueda fija, el canal anterior vuelve al centro | fix1, kbd1 | 5 de 5 |
| La X no cierra el programa | con cambios sin guardar la página bloquea el cierre (aviso `beforeunload`) y Electron no muestra nada: la ventana se quedaba abierta sin avisar (reproducido con el código anterior) | diálogo **Guardar / No guardar / Cancelar**; «Guardar» abre «Guardar como» si el proyecto aún no tiene archivo; al salir se espera a que pulsar-host termine (máx. 1,5 s) | close1 (app de escritorio real) | 5 de 5 |
| Retraso al tocar | muestras con silencio delante: órgano de tubos 25–40 ms, guitarra eléctrica limpia 15 ms, bajos 17–20 ms, cuerdas y flauta hasta 150 ms en algunas notas; en Windows, WASAPI compartido usa periodos de 10 ms o más | cada zona empieza en su primer frame audible (tools/levels.ts); en Windows, la primera vez se usa «Windows Audio (Low Latency Mode)» con ~256 muestras si existe | lvl1 (primer sonido tras la nota) | órgano 37 → 1 ms, guitarra limpia 16 → 3 ms, bajo eléctrico 20 → 2 ms, flauta 21 → 1 ms. **El modo de baja latencia de Windows no se ha probado en un Windows real** |
| Instrumentos bajos de volumen | la biblioteca se normalizaba por el pico más alto de cada instrumento: diferencias de hasta 23 dB | normalización por sonoridad (ponderación K, C3–C5 a velocity 100) a −20 LUFS, sin pasar de −1 dBFS por nota | lvl1 (render con el motor real) | antes −33,0 … −9,8 LUFS; ahora −21,0 … −19,4 LUFS |
| Falta un detector de acordes | — | nombre del acorde en vivo (C, Am7, G7/B, Cmaj9…, en español y con sus notas) en la barra superior y en el teclado en pantalla; QWERTY, ratón y MIDI | fix1 (incluye MIDI) | 7 de 7 |

Regresión: kbd1 11/11, pr1, pl1, inst2 (motor web) correctos; pr1 e inst2 con el motor nativo (pulsar-host recompilado de este código) correctos; plat.mjs (app de escritorio, motor nativo, JACK dummy) RESULTADO OK.

Cómo repetirlas: con `dist` servido en el puerto 8765, `node tests/fix1.mjs` y `node tests/lvl1.mjs`; `DAW_DIR=$PWD xvfb-run -a node tests/native/close1.mjs` para la X.

## Pitch bend por patrón (2026-12-12)

Reporte: «el bend modifica todos los patrones, no solo el que seleccionas». El pitch bend (rueda del teclado y knob BEND del canal) es del canal, como en una rueda real, así que sonaba en todos los patrones de ese canal. Ahora el Piano Roll tiene un carril **BEND** por patrón (selector VEL / BEND bajo las teclas): lo dibujado solo suena en ese patrón, y al terminar el patrón (o un clip cortado) el canal vuelve a su bend.

| Prueba | Web | Nativo |
|---|---|---|
| bend1: canción A (con bend) → B (sin bend), modo patrón, clip cortado, rampa, parar, dibujar / borrar / deshacer | 10 de 10 | 9 de 9 (el bend en vivo al parar se comprueba en web) |

## Revisión manual completa (2026-12-13, contenedor Linux: Chromium y app de escritorio con JACK dummy)

Recorrido con clics reales por Channel Rack, Piano Roll, Playlist, Mixer, Browser, exportación, grabación, guardar / abrir y cierre. Fallos encontrados y corregidos:

| Fallo | Corrección | Prueba |
|---|---|---|
| «Clonar canal» (menú del canal y Alt+C) no hacía nada | la copia de los steps fallaba dentro de immer; ahora se copia bien (steps, notas y bend) | qa1 |
| Tras un clic que no cambia nada (knob, tempo, seleccionar una nota), Ctrl+Z parecía no hacer nada y se perdía el rehacer | los gestos sin cambios ya no dejan pasos en el historial ni borran el rehacer | qa1 |
| Tras reiniciar, abrir una ventana (F5/F6/F7…) a veces no la ponía delante | el orden de ventanas guardado se respeta al arrancar | qa1 |
| Las notas grabadas (MIDI / teclado) quedaban un poco tarde: se tomaba la posición que se calcula, no la que se oye | se descuenta la latencia de salida | rec2 |
| En modo canción, una nota grabada caía en otro sitio del patrón si el clip no empezaba en un múltiplo del patrón | la posición se cuenta desde el clip que suena | rec2 |
| El selector del carril del Piano Roll se veía cortado («VELO…») | etiquetas VEL / BEND | (visual) |
| Espacio pausaba (en FL Studio detiene y vuelve al inicio) | Espacio = reproducir / detener, Ctrl+Espacio = pausa, Fin = detener (cambio pedido por Gerardo) | qa2 |

| Prueba | Web | Nativo |
|---|---|---|
| qa1: clonar canal, historial sin pasos vacíos, ventanas tras reiniciar | OK | — (solo interfaz) |
| qa2: steps con clics, Espacio / Ctrl+Espacio, mute/solo de canal y de pista, reverb desde el slot (cola) y bypass | OK | OK |
| rec2: grabación de notas con latencia y clip desplazado | OK | OK |
| pr1, pl1, inst2, bend1, fix1, kbd1, close1, plat | OK | OK |
| Exportar la demo a WAV 24 bits, MP3 y OGG desde la ventana | 25,6 s, pico −0,1 dBFS, los tres archivos válidos (ffprobe) | — |

## Rueda de pitch bend fija (2026-12-13)

Reporte en la v0.1.2: «la barra del bend del teclado virtual se sigue regresando». Estaba en «Retorno» por defecto (y la versión anterior guardaba Retorno al abrir el teclado). Ahora es **Fijo por defecto**, el botón es más visible (🔒 Fijo / ↺ Retorno), dos arrastres seguidos ya no la devuelven al centro (el navegador lo contaba como doble clic), funciona con el dedo (sin desplazar la página, aunque el sistema cancele el gesto) y clic derecho la centra.

| Prueba | Web | Nativo |
|---|---|---|
| fix1 (rueda: Fijo por defecto, dos arrastres, táctil, clic derecho, Retorno, doble clic, cambio de canal) | 24 de 24 | — (solo interfaz) |
| bend2: tras soltar la rueda, una nota nueva suena +2 st medidos (Tri-Synth, piano, cuerdas, saxo) | 1,97 / 1,95 / 2,02 / 2,03 st | barra fija tras 2 s con sampler, Tri-Synth y multisample |
| kbd1 (modo Retorno) | 11 de 11 | |

## Lo que falta verificar (necesita hardware o una máquina concreta)

1. **Windows 11 de escritorio con una interfaz real**: ASIO con el controlador del fabricante, WASAPI exclusivo
   con la tarjeta, latencia real con un teclado MIDI, y el aviso de SmartScreen al instalar.
2. **MIDI físico en Windows**: la máquina de GitHub no tiene puertos MIDI y Windows no trae puertos virtuales, así
   que en Windows solo se comprobó que el sistema MIDI arranca (lista de entradas vacía). El código de MIDI es el
   mismo de Chromium que sí se probó con un puerto virtual en macOS.
3. **macOS con una interfaz real** y en un Mac sin las herramientas de desarrollo; Gatekeeper con una app
   descargada de internet (ver DISTRIBUCION.md).
4. **Linux con tarjeta real**: ALSA directo (la máquina de GitHub no tiene /dev/snd), JACK real y PipeWire.
5. **Plugins comerciales de terceros** (VST3/AU): solo se probaron los dos plugins de prueba del repositorio.
6. **Proyectos entre sistemas con plugins reales**: el aviso de plugins que faltan se probó en Linux con un plugin
   de Windows simulado.

## Cómo repetir las pruebas

* **GitHub**: Actions → escritorio → Run workflow (se pueden elegir los sistemas).
* **Web**: `npm run build`, servir `dist/` en el puerto 8765 (con `instruments/` enlazado dentro) y ejecutar
  `node tests/<prueba>.mjs`.
* **Escritorio (Linux)**: `jackd -d dummy -r 48000 -p 256 &` y luego `xvfb-run -a node tests/native/<prueba>.mjs`.
* **Sin tarjeta de sonido**: `CI_NO_DEVICE=1` hace que e11 y e13 prueben solo los renders.
