#!/usr/bin/env bash
# Installs the bundled Cascadia Mono NF fonts for the current user.
#   Linux:   ~/.local/share/fonts/m31a/ (refreshes the font cache)
#   macOS:   ~/Library/Fonts/
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

case "$(uname -s)" in
  Linux)
    dest_dir="${XDG_DATA_HOME:-$HOME/.local/share}/fonts/m31a"
    ;;
  Darwin)
    dest_dir="$HOME/Library/Fonts"
    ;;
  *)
    echo "install-fonts.sh supports Linux and macOS; on Windows use install-fonts.ps1" >&2
    exit 1
    ;;
esac

mkdir -p "$dest_dir"
for font in CascadiaMonoNF-Regular.ttf CascadiaMonoNF-Bold.ttf CascadiaMonoNF-Italic.ttf CascadiaMonoNF-BoldItalic.ttf; do
  if [[ ! -f "$script_dir/$font" ]]; then
    echo "Bundled font not found: $script_dir/$font" >&2
    exit 1
  fi
  cp -f "$script_dir/$font" "$dest_dir/$font"
  echo "Installed $font -> $dest_dir/$font"
done

if [[ "$(uname -s)" == "Linux" ]] && command -v fc-cache >/dev/null 2>&1; then
  fc-cache -f "$dest_dir"
fi

echo ""
echo "Done. Select the font face \"Cascadia Mono NF\" in your terminal profile, then restart the terminal."
