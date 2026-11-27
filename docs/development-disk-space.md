# Miejsce na dysku podczas pracy z Dockerem i WSL

`ext4.vhdx` w `AppData\Local\wsl` jest dyskiem całego Ubuntu, razem z repozytorium
i bazami. Nie należy go usuwać. Zwolnienie miejsca w Linuksie nie musi od razu
zmniejszyć pliku na Windowsie.
[Opis Microsoft](https://learn.microsoft.com/windows/wsl/disk-space).

17.11.2026 usunięto odtwarzalny cache budowania, niepotrzebne obrazy testowe
i cache pobranych pakietów. Zachowano kod, obrazy aplikacji oraz wolumeny
`nutriplan_pgdata` i `nutriplan_redisdata`. Kopie zmian i baz są na Windowsie
w prywatnym `AppData\Local\NutriPlanMaintenance`. Po `fstrim` i kompaktowaniu
dysk zmalał z **100,65 do 20,40 GiB**; wolne C: wzrosło z **6,16 do 86,41 GiB**.

Lokalny Docker ma w `/etc/docker/daemon.json` włączone GC z
`builder.gc.defaultKeepStorage = "4GB"`. To cel sprzątania cache, a nie twardy
limit wszystkich obrazów i aktywnej budowy.
[Zasady GC Dockera](https://docs.docker.com/build/cache/garbage-collection/).

Runner E2E:

- domyślnie wykorzystuje obrazy po porównaniu SHA-256 źródeł usług z checkoutem;
- `--build` buduje backend raz na całą serię, używa własnych tagów i usuwa je
  po zakończeniu; po zmianie wersji zależności należy użyć tego wariantu;
- na WSL sprawdza fizyczne wolne miejsce na `/mnt/c`: minimum 20 GiB do testów
  lub 40 GiB przed budową;
- usuwa pobrany przez siebie obraz przeglądarki i cache budowania również przy
  błędzie; obrazu obecnego przed testem nie usuwa;
- każda runda usuwa własne kontenery, sieci i wolumeny testowe;
- zachowuje lokalne nagrania i raporty, zwykle kilka MB na scenariusz.

Inne dłuższe sesje budowania również kończ kontrolą `docker system df` oraz
sprzątaniem cache przez `docker builder prune --all --force`. Nie usuwaj wolumenów
przy ogólnym sprzątaniu systemu - są tam bazy.

Jeśli dane nadal zajmują miejsce na Windowsie, wykonaj `sudo fstrim -v /`, zapisz
pracę i zatrzymaj usługi, a następnie w **PowerShellu Windows**:

```powershell
wsl --manage Ubuntu --compact
```

Ta opcja jest dostępna w zainstalowanym tutaj WSL 3.0.5. Kompaktowanie zatrzymuje
Ubuntu i rozłącza zdalną sesję. Po operacji ponownie uruchom Ubuntu. Nie wykonuj
tego w trakcie testów.
