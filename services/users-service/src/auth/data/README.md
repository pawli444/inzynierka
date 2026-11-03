# Słownik popularnych haseł

Snapshot pobrany 2026-11-02 z projektu SecLists:
https://github.com/danielmiessler/SecLists/blob/master/Passwords/Common-Credentials/10k-most-common.txt

Kopia common-passwords.txt zawiera oryginalną listę; licencja MIT znajduje się w
LICENSE-SecLists.txt. Dopasowanie ignoruje wielkość liter i normalizuje NFKC.
Polityka projektu dodaje jawnie password123 (kryterium I-017). Nie zmienia to
normalizacji samego hasła zapisywanego przez bcrypt: porównujemy oryginalne bajty.
Lista jest statyczna, nie wymaga zewnętrznego API i nie obejmuje wszystkich wycieków.
