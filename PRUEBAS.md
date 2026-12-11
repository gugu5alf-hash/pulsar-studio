# Matriz de validación de Pulsar Studio (etapa 3)

Cómo leer la tabla:

* **Implementado**: el código existe.
* **Compilado**: se ha compilado para ese sistema.
* **Probado**: se ha ejecutado con una prueba automática que comprueba el resultado.
* **Hardware real**: se ha verificado con una tarjeta de sonido, un controlador MIDI o un plugin comercial reales.

Todo se ha hecho en un contenedor Linux x86-64 sin tarjeta de sonido. Los sustitutos usados fueron:

* audio: un servidor **JACK "dummy"** (`jackd -d dummy`), que se comporta como una tarjeta pero no tiene salida física;
* MIDI: mensajes **inyectados** por el mismo camino que el MIDI de hardware.

**No he tenido máquina Windows ni macOS.** Para esos sistemas hay un flujo de GitHub Actions (`.github/workflows/desktop.yml`) que compila, prueba y empaqueta. Todavía no se ha ejecutado porque el repositorio no está conectado a GitHub.

## Por plataforma

| Plataforma | Implementado | Compilado | Probado | Hardware real |
|---|---|---|---|---|
| Web (Chrome/Edge) | sí | sí | sí: 15 pruebas Playwright (ver abajo) | no (sin altavoces ni MIDI físico) |
| Linux x64: app Electron + motor nativo | sí | sí | sí: pruebas e7–e15 y proto (JACK dummy) | **no** |
| Linux: AppImage y .deb | sí | sí: generados aquí | sí: el .deb instalado y el AppImage arrancan, cargan motor y biblioteca, suenan por JACK y exportan igual que la web (e15) | **no** |
| Linux: ALSA | sí (JUCE) | sí | solo detección del tipo de dispositivo (no hay /dev/snd en el contenedor) | **no** |
| Linux: JACK | sí | sí | sí (servidor dummy, búfer de 64 y 256) | **no** |
| Linux: PipeWire | a través de su capa JACK (`pipewire-jack`), recomendada por el .deb | — | **no** | **no** |
| Windows 11: WASAPI exclusivo/compartido, DirectSound | sí (JUCE; el selector de tipo los muestra) | **no** (pendiente de CI) | **no** | **no** |
| Windows 11: ASIO | sí, si se compila con el SDK de ASIO (`-DPULSAR_ASIO_SDK`, variable `ASIO_SDK_URL` en CI) | **no** | **no** | **no** |
| Windows: instalador NSIS y versión portable | configurado (electron-builder) | **no** | **no** | **no** |
| macOS (ARM64 + x64, Universal): CoreAudio, CoreMIDI | sí (JUCE); no se usa ASIO en macOS | **no** (pendiente de CI) | **no** | **no** |
| macOS: AudioUnit | sí (`JUCE_PLUGINHOST_AU=1`) | **no** | **no** | **no** |
| macOS: .dmg, firma y notarización | configurado; necesita certificado Developer ID y cuenta de Apple | **no** | **no** | **no** |

**No declaro compatible ninguna plataforma que no se haya ejecutado.** Hoy solo se ha ejecutado Linux, y siempre sin hardware real.

## Por función (Linux, motor nativo, sin hardware real)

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

## Lo que falta verificar (necesita hardware o una máquina concreta)

1. **Windows 11 con una interfaz real**: ASIO (con el driver del fabricante), WASAPI exclusivo y compartido, cambio de búfer y frecuencia, latencia real con un teclado MIDI, y el instalador y la versión portable.
2. **macOS (Apple Silicon e Intel)**: CoreAudio, CoreMIDI, AudioUnit, el .dmg Universal, y la firma y notarización (necesitan cuenta de desarrollador de Apple).
3. **Linux con tarjeta real**: ALSA directo, JACK real y PipeWire.
4. **Plugins comerciales de terceros** (VST3/AU): solo se han probado los dos plugins de prueba propios.
5. **Proyectos entre sistemas** con plugins: el aviso de plugin o instrumento ausente funciona (e13), pero no se ha probado con plugins de verdad en dos sistemas. Un plugin binario de un sistema no funciona en otro: hay que instalar su versión para cada sistema.

## Cómo repetir las pruebas

* **Web**: `npm run build`, servir `dist/` en el puerto 8765 (con `instruments/` enlazado dentro) y ejecutar `node tests/<prueba>.mjs`.
* **Escritorio (Linux)**: `jackd -d dummy -r 48000 -p 256 &` y luego `xvfb-run -a node tests/native/<prueba>.mjs`.
* **Sin tarjeta de sonido (CI)**: `CI_NO_DEVICE=1` hace que e11 y e13 prueben solo los renders.
