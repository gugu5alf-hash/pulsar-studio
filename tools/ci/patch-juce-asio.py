# JUCE 8.0.9 usa `long` en la API de ASIO; el SDK de ASIO 2.3.5+ (el que Steinberg publica con licencia GPLv3)
# usa ASIOInt32, que en Windows de 64 bits no es `long`, y MSVC no compila. JUCE 9 ya lo corrige con el mismo
# alias; aquí se aplica ese cambio mínimo a la copia de JUCE 8.0.9 que usa la compilación.
#   python tools/ci/patch-juce-asio.py native/JUCE
import re, sys, pathlib
f = pathlib.Path(sys.argv[1]) / 'modules/juce_audio_devices/native/juce_ASIO_windows.cpp'
s = f.read_text(encoding='utf-8')
if 'PULSAR_ASIOINT32' in s:
    print('ya parcheado'); sys.exit(0)
n = len(re.findall(r'\blong\b', s))
s = re.sub(r'\blong\b', 'ASIOInt32', s)
s = s.replace('namespace juce\n{', 'namespace juce\n{\n\n// PULSAR_ASIOINT32: ASIOInt32 llegó con el SDK 2.3.5; en los anteriores es long\nusing ASIOInt32 = decltype (ASIOBufferInfo::channelNum);\n', 1)
if 'PULSAR_ASIOINT32' not in s:
    sys.exit('no se encontró "namespace juce"')
f.write_text(s, encoding='utf-8')
print(f'parcheado: {n} usos de long -> ASIOInt32')
