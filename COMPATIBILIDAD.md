# Informe de compatibilidad por sistema operativo

Estado de Pulsar Studio de escritorio a 12/12/2026 (versión 0.1.0). Los niveles son los de `PRUEBAS.md`:
**C** compilado · **A** prueba automática · **V** probado con dispositivo virtual del sistema · **H** hardware real.
Ninguna fila llega a **H**: no he tenido interfaces de audio, teclados MIDI físicos ni plugins comerciales.

Ejecuciones de referencia en GitHub Actions: 48913489633 (Windows y Linux) y 48910918631 (macOS).

## Windows x64 (prioridad)

Máquina: Windows Server 2025 de GitHub (núcleo de Windows 11 24H2), tarjeta virtual VB-CABLE, FlexASIO como
controlador ASIO. **No es un PC con Windows 11 de escritorio.**

| Función | Nivel | Resultado |
|---|---|---|
| Motor nativo JUCE (`pulsar-host.exe`, MSVC) | C, A | arranca; versión y formatos correctos |
| Electron + interfaz | C, A | abre, carga el motor y la biblioteca |
| Audio WASAPI compartido ("Windows Audio") | V | suena; reloj del dispositivo al ritmo correcto (0,99–1,00); 0 cortes; nota en vivo medida ~11–18 ms |
| Audio WASAPI exclusivo | V | suena; reloj correcto; 0 cortes; ~21 ms (salida 512 muestras). Ver la nota de abajo sobre el cambio rápido de modo |
| Audio WASAPI baja latencia | V | suena; reloj correcto; 0 cortes; ~13 ms |
| DirectSound | V | suena; reloj correcto; 0 cortes; ~21–23 ms |
| ASIO (compilado con el SDK de Steinberg 2.3.5+, GPLv3) | V (vía FlexASIO) | suena por la ruta ASIO real del motor; reloj correcto; 0 cortes. FlexASIO usa un búfer de 960 muestras, así que la latencia (~80–100 ms) **no** representa la de una interfaz ASIO real |
| Grabación (entrada del dispositivo) | V | WASAPI: se graba la propia salida por el bucle de VB-CABLE (pico 0,064, como la nota tocada); hizo falta activar el permiso de micrófono de Windows |
| MIDI | A (parcial) | el sistema MIDI arranca; la máquina no tiene puertos MIDI y Windows no trae puertos virtuales: **sin probar con notas reales** |
| Plugins VST3 de prueba | A | escaneo, instrumento + efecto, 440 Hz, automatización +6 dB, guardar/reabrir (correlación 1), exportar WAV, editor gráfico abierto y cerrado |
| 28 instrumentos de la biblioteca | A | motor nativo = web en los 28 |
| Instalador EXE (NSIS) | A | instalación silenciosa por usuario, acceso en el menú Inicio, motor y biblioteca dentro, la app instalada pasa la prueba completa, desinstalación limpia |
| Versión portable (EXE) | C | generada; no se ha ejecutado en la prueba |
| Firma de código | — | **sin firmar** (SmartScreen avisará) |

Nota sobre WASAPI: en una ronda anterior, al pasar de exclusivo a baja latencia sin pausa entre los dos, el
segundo no arrancó una vez y el exclusivo corrió a medio ritmo. Con el dispositivo cerrado y 1 segundo de pausa
entre modos, los cinco tipos funcionan en la app de desarrollo y en la instalada. Puede ser cosa de la tarjeta
virtual; hay que comprobarlo con una interfaz real cambiando de modo en Preferencias.

Permiso de micrófono: Windows 11 puede bloquear la entrada de audio a las apps de escritorio
(Configuración → Privacidad y seguridad → Micrófono → "Permitir que las aplicaciones de escritorio accedan").
Si está desactivado, Pulsar Studio no puede abrir la entrada para grabar.

## macOS Apple Silicon (arm64)

Máquina: macOS 15.8 de GitHub, tarjeta virtual Background Music, puerto MIDI virtual con python-rtmidi.

| Función | Nivel | Resultado |
|---|---|---|
| Motor nativo (arm64) | C, A | arranca; formatos VST3 y AudioUnit |
| CoreAudio en vivo | V | suena; reloj del dispositivo en marcha; 0 cortes |
| Grabación por CoreAudio | V | se graba la propia salida por el bucle de Background Music |
| CoreMIDI | V | las notas del puerto virtual tocan el canal seleccionado |
| Plugins VST3 de prueba | A | igual que en Windows |
| Plugins AudioUnit de prueba | A | `auval` los valida (efecto e instrumento); escaneo, sonido, automatización, guardar/reabrir, exportar, editor |
| 28 instrumentos | A | motor nativo = web |
| DMG + app | A | se monta, se copia a Aplicaciones, la app instalada pasa la prueba completa |
| Firma | — | firma ad hoc; **sin Developer ID ni notarización**: Gatekeeper la rechaza (abrir con clic derecho → Abrir) |
| ASIO | — | no se usa en macOS (CoreAudio) |

## macOS Intel (x64)

Máquina: macOS 15 Intel de GitHub. Mismos resultados que Apple Silicon en todas las filas (motor x86_64,
CoreAudio, grabación, CoreMIDI, VST3, AU con `auval`, 28 instrumentos, DMG instalado y probado). Sin firmar.

## Linux x64

Máquinas: Ubuntu 24.04 de GitHub y el contenedor de desarrollo, con JACK "dummy".

| Función | Nivel | Resultado |
|---|---|---|
| Motor nativo, Electron | C, A | correcto |
| JACK | V | en vivo y grabación (bucle de JACK) |
| ALSA | C | compilado; las máquinas no tienen /dev/snd: **sin probar** |
| PipeWire | — | a través de `pipewire-jack`; **sin probar** |
| MIDI | — | las máquinas no tienen secuenciador ALSA: **sin probar** en Linux (sí en macOS) |
| Plugins VST3 de prueba, 28 instrumentos | A | correctos |
| .deb | A | se instala con apt y la app instalada pasa la prueba completa |
| AppImage | A | probado en la etapa 3 (arranca, suena y exporta igual que la web) |

## Proyectos entre sistemas

* Los proyectos (`.pulsar.json`) son los mismos en todos los sistemas.
* Los plugins son binarios de cada sistema. Si un proyecto usa un plugin que no está instalado en el equipo
  (por ejemplo, un VST3 de Windows abierto en macOS), Pulsar Studio avisa con su nombre y formato, el canal queda
  en silencio y sus ajustes se conservan para cuando se instale la versión de ese sistema (probado en Linux con
  un plugin de Windows simulado).
* Igual con los instrumentos de la biblioteca o importados que falten.

## Qué haría falta para declarar compatible cada sistema

1. Windows 11: probar en un PC real con una interfaz con controlador ASIO, WASAPI exclusivo con la tarjeta real,
   un teclado MIDI USB y algún plugin comercial; instalar el EXE descargado (aviso de SmartScreen).
2. macOS: lo mismo en un Mac real, y firmar y notarizar con una cuenta de Apple Developer.
3. Linux: una tarjeta real con ALSA, JACK y PipeWire, y un teclado MIDI.
