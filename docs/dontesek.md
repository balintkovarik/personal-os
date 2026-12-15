# Döntések és kézi teendők

Ez a lista a Phase 3 lezárása (web app + szerverbekötés + adatmigráció) után maradt. Minden döntésnél ott a javaslatom, és az, hogy most mi történik, ha nem szólsz.

## 1. Amit neked kell megcsinálnod

1. **Jóváhagyás:** minden a `phase-3-complete` ágon van, helyben commitolva. Ha rendben van, kérd a pusht és a beolvasztást a `main`-be.
2. **VPS megvásárlása** (Rackhost): Debian, SSH-kulccsal. Utána a lépések a [deploy.md](deploy.md) szerint.
3. **Domain / DNS:** `A` rekord az app domainjére (pl. `train.<domained>`), a szerver IP-jére.
4. **Jelszavak a szerver `.env` fájljába:** új, hosszú `POSTGRES_PASSWORD`, ne a gépeden használt. A fájl soha nem kerül gitbe.
5. **Mentési kulcs:** `age-keygen`. A privát kulcs a jelszókezelődbe kerül, a nyilvános (`age1…`) a szerver `.env` fájljába.
6. **Külső mentési tárhely:** pl. Hetzner Storage Box vagy Backblaze B2, `rclone config`, majd `BACKUP_REMOTE` a `.env`-ben. Enélkül a mentés csak a szerveren van, és a roadmap „separate storage” pontja nem teljesül.
7. **Belépés létrehozása:** `pos user <név>`, legalább 12 karakteres jelszóval. Én nem hoztam létre felhasználót a valódi adatbázisban.
8. **Tailscale** (ajánlott): utána a nyilvános SSH bezárható.
9. **Első mentés visszaállítási próbája:** `scripts/restore-test.sh`. A roadmap szerint a Phase 1 csak ezzel kész.
10. **iPhone:** Safari → Share → Add to Home Screen.
11. **Kéthetes párhuzamos naplózás** (Phase 3 próbaidő), aztán a RepCount elhagyása.

## 2. Döntések (javaslattal)

| # | Kérdés | Javaslatom | Ha nem szólsz |
|---|---|---|---|
| 1 | **Pihenőidő-értesítés zárt appnál.** A hang, a rezgés és az értesítés csak akkor szól, ha az app él (előtérben, vagy épp a háttérbe került). Lezárt telefonon a webappból biztos értesítés csak Web Pusht küldő szerverrel menne (iOS 16.4+). | Nézd meg az edzőteremben, mennyire zavar. Ha nagyon, építsük meg a Web Pusht. | Marad így. |
| 2 | **Egy felhasználó, egy adatkészlet.** Bármelyik létrehozott felhasználó ugyanazt az adatot látja. | Személyes appnál így jó. Ha valaha más is használná, külön adatkészlet kell. | Marad így. |
| 3 | **Kijelentkezéskor a telefonról törlődik a helyi másolat** (a szerveren megmarad). Ha van még el nem küldött változás, az app figyelmeztet. | Így biztonságos, ha elveszik a telefon. | Marad így. |
| 4 | **Rutinból indított edzés:** a sorozatok előre ki vannak töltve a legutóbbi (vagy rutin szerinti) súllyal és ismétléssel. A RepCount ezt halványan, javaslatként mutatja. | Előre kitöltve gyorsabb (egy koppintás a pipa). Ha zavar, átírom halvány javaslatra. | Előre kitöltve. |
| 5 | **CSV-export mindig kg-ban** (az adat kg-ban tárolódik), akkor is, ha az app lb-re van állítva. | Maradjon kg; a JSON-export a teljes mentés. | kg. |
| 6 | **RepCount CSV importálása a böngészőből** nincs, csak a szerveren (`pos import repcount`). | Ha a RepCount-ot leállítod, erre többé nincs szükség. | Csak a szerveren. |
| 7 | **Ha a gyakorlatlista (`catalog/exercises.toml`) változik, nem írja felül az appban szerkesztett gyakorlatokat.** Csak az újakat veszi fel. | Így az appbeli szerkesztés a mérvadó. | Így marad. |
| 8 | **Alias törölt gyakorlatra:** ha egy appban törölt gyakorlat neve a katalógusban aliasként szerepel, egy későbbi RepCount-import oda írhat sorozatokat. | A RepCount leállítása után ez nem fordul elő. Addig ne törölj importált gyakorlatot, inkább vond össze (Transfer). | Nincs változás. |
| 9 | **Kék kiemelőszín sötét módban:** a gombokon a fehér szöveg kontrasztja a sötét változatnál kicsit gyengébb. | Nézd meg a telefonon. Ha gyenge, a `--brand-accent` sötét árnyalatát egy tokenben módosítom. | Marad. |
| 10 | **Ütközés két eszköz között:** ha ugyanazt az edzést két eszközön, offline szerkeszted, a később mentett változat nyer, egészben (nem mezőnként). | Egy embernél ez ritka, így megfelel. | Marad. |
| 11 | **Szerverkapcsolat nélküli használat:** szerver nélkül az app csak a telefonon tárol. A „Load demo data” csak ilyenkor látszik. | Rendben. | Marad. |

## 3. RepCount-funkciók, amik webappban nem (vagy csak részben) valósíthatók meg

- Apple Health-szinkron, Apple Watch-app, widget, Live Activity / zárolt képernyős időzítő: ezekhez natív iOS-app kell. A testsúly és az egészségadatok a Phase 5-ben jönnek (iOS Shortcuts → szerver).
- iCloud-szinkron: helyette a saját szerver végzi a szinkront.
- Előfizetés, fiókkezelés, megosztás közösségi oldalra: nem kell. A „Share” a rendszer megosztását vagy a vágólapot használja.

## 4. Ellenőrizve

- Minden teszt zöld:
  - Python: 34;
  - Vitest: 38;
  - Playwright helyi módban: 13;
  - Playwright valódi szerverrel és tesztadatbázissal: 3 (belépés, letöltés, feltöltés, második eszköz, kijelentkezés).
- A valódi adatbázis egy másolatán a teljes app működött:
  - a teljes edzéstörténet első szinkronja kb. 0,5 mp;
  - a statisztika, a grafikonok és a rekordok rendben.

  A másolatot és az ideiglenes felhasználót utána töröltem.
- A titkosított mentés és a visszaállítás a valódi adatokkal működött: az edzések és sorozatok száma egyezik.
- A Docker-image elkészül és elindul. Személyes adat nincs benne: a `.dockerignore` csak a kódot engedi be.
