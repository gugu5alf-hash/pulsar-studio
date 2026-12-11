#!/bin/bash
# Descarga las fuentes libres de la biblioteca de instrumentos (ver LICENSES/INSTRUMENTOS.md).
# Uso: tools/fetch-instrument-sources.sh <carpeta-destino>
#      luego: npx rolldown tools/buildlib.ts -o buildlib.mjs -p node && node buildlib.mjs <carpeta-destino> instruments
set -e
DEST=${1:-libsrc}; mkdir -p "$DEST"; cd "$DEST"
for spec in "sgossner/VSCO-2-CE SFZ" "sgossner/VCSL" "mrbumpy409/GeneralUser-GS" "sfzinstruments/SplendidGrandPiano" "sfzinstruments/GregSullivan.E-Pianos" "sfzinstruments/karoryfer.black-and-green-guitars" "sfzinstruments/karoryfer.black-and-blue-basses" "sfzinstruments/karoryfer.meatbass"; do
  set -- $spec; name=$(basename $1)
  [ -d "$name" ] && continue
  if [ -n "$2" ]; then git -c core.autocrlf=false clone -q --depth 1 -b $2 https://github.com/$1 $name; else git -c core.autocrlf=false clone -q --depth 1 https://github.com/$1 $name; fi
  # algunos repositorios marcan los .wav como texto: sin esto la conversión de fin de línea corrompe el audio
  (cd $name && echo "* -text" > .git/info/attributes && git rm -q -r --cached . && git -c core.autocrlf=false reset -q --hard)
  echo "ok $name"
done
