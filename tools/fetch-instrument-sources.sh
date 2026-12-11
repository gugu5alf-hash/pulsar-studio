#!/bin/bash
# Descarga las fuentes libres de la biblioteca de instrumentos (ver LICENSES/INSTRUMENTOS.md).
# Uso: tools/fetch-instrument-sources.sh <carpeta-destino>
#      luego: npx rolldown tools/buildlib.ts -o buildlib.mjs -p node && node buildlib.mjs <carpeta-destino> instruments
set -e
DEST=${1:-libsrc}; mkdir -p "$DEST"; cd "$DEST"
for spec in "sgossner/VSCO-2-CE SFZ" "sgossner/VCSL" "mrbumpy409/GeneralUser-GS" "sfzinstruments/SplendidGrandPiano" "sfzinstruments/GregSullivan.E-Pianos" "sfzinstruments/karoryfer.black-and-green-guitars" "sfzinstruments/karoryfer.black-and-blue-basses" "sfzinstruments/karoryfer.meatbass"; do
  set -- $spec; name=$(basename $1)
  [ -d "$name" ] && continue
  if [ "$name" = VCSL ]; then
    # de VCSL (casi 10 GB) solo se usa el saxo tenor: checkout parcial
    git -c core.autocrlf=false clone -q --depth 1 --filter=blob:none --sparse https://github.com/$1 $name
    (cd $name && git sparse-checkout set "Aerophones/Reed Aerophones/Tenor Saxophone")
  elif [ -n "$2" ]; then git -c core.autocrlf=false clone -q --depth 1 -b $2 https://github.com/$1 $name; else git -c core.autocrlf=false clone -q --depth 1 https://github.com/$1 $name; fi
  # algunos repositorios marcan los .wav como texto: sin esto la conversión de fin de línea corrompe el audio
  [ "$name" = VCSL ] || (cd $name && echo "* -text" > .git/info/attributes && git rm -q -r --cached . && git -c core.autocrlf=false reset -q --hard)
  rm -rf $name/.git   # el historial no hace falta y ocupa tanto como las muestras
  echo "ok $name"
done
