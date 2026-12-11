# Distribuir Pulsar Studio

Qué hay que cumplir para entregar los instaladores a otras personas (gratis o de pago).

## 1. Licencia del programa: AGPLv3

La app de escritorio incluye el motor `pulsar-host`, hecho con JUCE 8 bajo AGPLv3, así que toda la app se
distribuye bajo **AGPL-3.0-or-later** (ver `LICENSE`).

Al entregar un instalador hay que:

* Incluir el texto completo de la licencia. Va en `resources/LICENSES/AGPL-3.0.txt` dentro de la app; la
  compilación de GitHub Actions lo descarga de gnu.org. Una compilación local sin ese archivo **no se debe
  distribuir** (ver `BUILD.md`).
* Dar acceso al **código fuente correspondiente completo**: interfaz, Electron, motor nativo, herramientas,
  scripts de compilación y pruebas. Basta con publicar el zip del código junto al instalador, o el enlace a
  un repositorio público con la misma versión (etiqueta `vX.Y.Z`). Si el repositorio es privado, hay que
  entregar el zip.
* Mantener los avisos de copyright y de licencia de terceros (`LICENSES/`).
* AGPL también cubre el uso por red: si algún día la versión web se ofrece como servicio con el motor
  nativo, hay que ofrecer el código a sus usuarios.

Se puede cobrar por el programa, pero quien lo reciba puede redistribuirlo bajo la misma licencia. Para
distribuirlo con otra licencia (cerrada) hace falta una licencia comercial de JUCE.

## 2. Componentes de terceros

Ver `LICENSES/TERCEROS.md` (código) y `LICENSES/INSTRUMENTOS.md` (muestras). Puntos a vigilar:

* **ASIO**: el SDK de Steinberg se usa bajo GPLv3 (compatible con AGPLv3). "ASIO" es marca de Steinberg: no
  uses su logotipo sin el acuerdo de marca de Steinberg; nombrarlo en el texto es descriptivo.
* **VST3**: el SDK es MIT (desde la versión 3.8). El logotipo "VST" también requiere el acuerdo de marca de
  Steinberg.
* **Muestras CC-BY 3.0** (VSCO 2 CE, VCSL según el instrumento): la atribución de `INSTRUMENTOS.md` debe ir
  dentro de la app (ya está en `resources/LICENSES`) y en la página de descarga.
* **GeneralUser GS 2.0**: permite el uso y la distribución en programas; se conserva su aviso.
* **LAME** (exportar MP3, LGPL): va como módulo WebAssembly sin modificar dentro de la interfaz.
* **Electron/Chromium**: la app incluye `LICENSES.chromium.html` (lo añade Electron automáticamente).

Herramientas que solo usa la compilación automática y **no** se distribuyen: VB-CABLE (tarjeta virtual de
Windows), Background Music (macOS), FlexASIO (controlador ASIO de prueba), python-rtmidi (puerto MIDI virtual),
Playwright.

## 3. Firma de código y avisos de seguridad

Los instaladores que genera este repositorio **van sin firmar** mientras no se configuren certificados.
Consecuencias:

| Sistema | Sin firma | Qué hace falta para quitar el aviso |
|---|---|---|
| Windows 11 | SmartScreen muestra "Windows protegió tu PC". Se instala con "Más información" → "Ejecutar de todas formas". Algunos antivirus pueden avisar. | Certificado de firma de código (OV/EV, o Azure Trusted Signing) en los secretos `CSC_LINK` y `CSC_KEY_PASSWORD`. Con OV, SmartScreen deja de avisar al acumular reputación. |
| macOS | Gatekeeper bloquea la app ("no se puede abrir porque no se puede verificar el desarrollador"). Se abre con clic derecho → Abrir, o en Ajustes → Privacidad y seguridad → "Abrir igualmente". Si se descargó de internet y dice "está dañada": `xattr -cr "/Applications/Pulsar Studio.app"`. | Cuenta de Apple Developer (99 USD/año): certificado "Developer ID Application" (`CSC_LINK`, `CSC_KEY_PASSWORD`) y notarización (`APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`). |
| Linux | No hay firma obligatoria. | Opcional: firmar el .deb o publicar un repositorio APT firmado. |

Los secretos se añaden en GitHub → el repositorio → Settings → Secrets and variables → Actions. Con ellos el
mismo flujo firma (y en macOS notariza) sin más cambios.

## 4. Requisitos del sistema para los usuarios

| | Windows | macOS | Linux |
|---|---|---|---|
| Sistema | Windows 10 o 11, 64 bits (x64) | macOS 11 Big Sur o posterior | x86-64 con glibc 2.35+ (Ubuntu 22.04, Debian 12 o equivalentes) |
| Procesador | x64 | Apple Silicon (arm64) o Intel (x64): un DMG para cada uno | x64 |
| Audio | WASAPI (incluido); ASIO si la interfaz trae controlador ASIO | CoreAudio (incluido) | ALSA; JACK o PipeWire-JACK recomendados para baja latencia |
| Disco | ~800 MB instalado (la biblioteca de instrumentos ocupa ~230 MB) | igual | igual |
| Memoria | 4 GB mínimo, 8 GB recomendado | igual | igual |

Los plugins son binarios de cada sistema: un VST3 de Windows no funciona en macOS ni al revés. Al abrir un
proyecto en otro sistema, Pulsar Studio avisa de los plugins que faltan y conserva sus datos.
