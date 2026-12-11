# Trader na żywo

Wirtualny trader działający 24/7 na **prawdziwym rynku Binance Futures**. Pieniądze są wirtualne, a ceny, arkusze zleceń, finansowanie i likwidacje prawdziwe, na żywo. Pulpit po polsku otwierasz w przeglądarce, także na telefonie.

Pięć botów gra równolegle, każdy z własnym kapitałem:

| Bot | Chwyt |
|---|---|
| Łowca rakiet | nagły skok ceny i wolumenu na świecy 1m, wybicie z 15 minut, dźwignia 10× |
| Fala likwidacji | po kaskadzie wymuszonych likwidacji gra odbicie |
| Polowanie na finansowanie | long spot + short perpetual przy wysokim finansowaniu, zarabia na samym finansowaniu |
| Scalper arkusza | przewaga w arkuszu zleceń, wejście i wyjście zleceniami z limitem (tańsza prowizja maker) |
| Trend 15m | wybicie z kanału na świecach 15m (parametry z optymalizatora wpisujesz w `config.json`) |

Nad nimi **Szef**: osobny portfel złożony z botów, który co godzinę przesuwa kapitał do tych, którym idzie najlepiej.

Realizm: zlecenia rynkowe zjadają prawdziwy arkusz (20 poziomów), zlecenia z limitem wykonują się dopiero, gdy rynek przejdzie przez cenę. Do tego prawdziwe stawki finansowania co 8 h, likwidacja po cenie mark, dzienny limit straty, a po bankructwie nowa wpłata, przy czym wynik liczony jest zawsze od wszystkich wpłat. Stan zapisuje się na dysku co 15 s. Po restarcie bot sprawdza na świecach 1m, czy w czasie przerwy któraś pozycja nie trafiła w stop albo likwidację.

## Ważne: region serwera

Binance blokuje połączenia z USA i kilku innych krajów. **Serwer musi stać w Europie** (np. Frankfurt, Amsterdam). W złym regionie pulpit pokaże komunikat o braku połączenia z Binance.

## Uruchomienie na serwerze

### Railway (najprościej, z telefonu, ok. 5 $ miesięcznie)

1. Załóż konto na railway.com przez „Login with GitHub”.
2. Wybierz **New Project → Deploy from GitHub repo** i wskaż to repozytorium. W ustawieniach usługi (**Settings → Source**) wybierz gałąź `trader-bot`. Railway sam wykryje `Dockerfile`.
3. W **Settings** ustaw region na Europę (np. EU West).
4. Dodaj **Volume** z punktem montowania `/data`. Bez niego wynik zeruje się przy każdym wdrożeniu.
5. W **Variables** dodaj `ADMIN_PASSWORD` (hasło do panelu administratora) i opcjonalnie `VIEW_PASSWORD` (hasło do oglądania pulpitu).
6. W **Settings → Networking** kliknij **Generate Domain**. Dostaniesz link do pulpitu.

Nazwy przycisków na Railway mogą się nieco różnić, ale kroki są te same.

### Dowolny serwer VPS z Dockerem (np. Hetzner, OVH, Oracle Free Tier, region w Europie)

```bash
git clone -b trader-bot https://github.com/damianhk/knapsack-memes trader && cd trader
ADMIN_PASSWORD=twojehaslo docker compose up -d --build
```

Pulpit będzie pod adresem `http://ADRES_SERWERA:8080`.

### Bez Dockera (Node.js 22 lub nowszy)

```bash
npm start                 # prawdziwy rynek
npm run mock              # dane testowe, bez internetu
```

## Zmienne środowiskowe

| Zmienna | Znaczenie |
|---|---|
| `PORT` | port pulpitu, domyślnie 8080 |
| `DATA_DIR` | gdzie zapisywać stan, domyślnie `./data` (w Dockerze `/data`) |
| `ADMIN_PASSWORD` | hasło do panelu: reset, pauza, wznowienie botów |
| `VIEW_PASSWORD` | jeśli ustawione, pulpit wymaga hasła (dowolny login) |
| `DEPOSIT` | wirtualna wpłata na każdego bota, domyślnie 1000 USDT |
| `MOCK=1` | tryb testowy z losowymi danymi |

Parametry botów, prowizje i limity są w `config.json`.

## Uwaga

To symulacja. Szybkie strategie z dużą dźwignią zwykle tracą po kosztach. Kod nie składa prawdziwych zleceń i nie używa kluczy API. To nie jest porada inwestycyjna.
