#!/usr/bin/env bash
# Probe of the Flathub API (response formats) for the Alba Store.
mkdir -p out
curl -sS https://flathub.org/api/v2/appstream/com.spotify.Client > out/appstream.json
curl -sS https://flathub.org/api/v2/summary/com.spotify.Client > out/summary.json
curl -sS -X POST -H 'Content-Type: application/json' -d '{"query":"spotify","filters":[]}' https://flathub.org/api/v2/search > out/search.json
curl -sS "https://flathub.org/api/v2/search?locale=pt_BR" -X POST -H 'Content-Type: application/json' -d '{"query":"editor de video"}' > out/search-pt.json
curl -sS https://flathub.org/api/v2/popular/last-month > out/popular.json
curl -sS https://flathub.org/api/v2/collection/popular > out/collection-popular.json
pacman -S --noconfirm --needed flatpak > out/pacman-flatpak.txt 2>&1
flatpak remote-add --user --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo > out/flatpak-remote.txt 2>&1
timeout 900 flatpak install --user -y --noninteractive flathub com.spotify.Client > out/flatpak-install.txt 2>&1; echo "exit code $?" >> out/flatpak-install.txt
flatpak list --user --app --columns=application,name,version,size > out/flatpak-list.txt 2>&1
ls ~/.local/share/flatpak/exports/share/applications > out/exports.txt 2>&1
python3 -c "import json;d=json.load(open('out/appstream.json'));print(list(d.keys()))" > out/keys.txt 2>&1
