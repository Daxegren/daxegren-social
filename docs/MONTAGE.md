# Montage: klipp till musik

Monteringslagret klipper ihop flera klipp till en vertikal video (1080×1920, 30 bilder/s) som följer takten i ett musikspår. Det är det som skiljer en "bildsamling" från en produktion som känns gjord: snabba klipp på takten, hastighetsramper, enhetlig färgsättning, stora textkort och ljuddesign.

Allt går i ffmpeg och körs i GitHub Actions eller lokalt. Inga extra tjänster, ingen extra kostnad.

## Kommandot

```bash
social montage --clips a.mp4,b.mp4,c.mp4 --music spår.mp3 --duration 15
```

Klipp och musik är filvägar eller https-länkar. Utan `--out` sparas videon i lagringen och ett tillgångs-id skrivs ut (`--assets <id>` på ett utkast). Med `--out fil.mp4` skrivs en fil.

| Flagga | Betydelse |
| --- | --- |
| `--duration 15` | Önskad längd. Resultatet blir hela takter, så det kan bli något kortare. 4–60 s. |
| `--bpm 124` | Tempo. Utan den hittas det i musiken. Utan musik krävs den. |
| `--pattern calm\|mixed\|fast` | Klipptakt: lugn, blandad (standard) eller snabb. |
| `--grade none\|clean\|punchy\|dark\|warm` | Färgsättning. `punchy` är standard. |
| `--ramps off` | Stäng av hastighetsramper. |
| `--card "TEXT@2.5/1.5"` | Textkort. Kan upprepas, högst 8. `@b8/4` räknar i taktslag, `lower:` ger en rad nere i bild. |
| `--own 2,3` | Klipp (nummer) som är dina egna. De får ingen AI-etikett. |
| `--music-start 12` | Börja längre in i spåret (flyttas till närmaste taktslag). |
| `--no-sfx` | Utan whoosh och dunk. |
| `--label "text"` / `--no-label` | Annan etikett, eller ingen. `--no-label` kräver att alla klipp är markerade som egna. |

## Vad som händer

1. **Takt.** Musiken avkodas till mono och lågpassfiltreras (kickdrummar står ut). Från ljudstyrkans stigningar tas tempo (60–180 BPM) och var taktslagen faller. Säkerheten visas i procent. Är den låg skrivs en varning: ange då `--bpm`.
2. **Plan.** Klippen läggs på hela takter. Varje klipp börjar på ett taktslag. Samma klipp används aldrig två gånger i rad, och varje klipp fortsätter där det slutade. Långa klipp (4 slag) får slow motion, ett klipp i mitten får en "punch": långsamt, sedan ett snabbt ryck. Sista klippet går alltid i normal fart.
3. **Bild.** Varje klipp skalas och beskärs till 9:16, hastighetsrampen görs i sex korta steg, och klippen sätts ihop. Därefter färgsättning, en vit blixt på första slaget i varje takt, textkorten (med in- och uttoning) och AI-etiketten.
4. **Ljud.** Musiken normaliseras (−14 LUFS), tonas in och ut. Ovanpå läggs whoosh före klippen och en dunk på första slaget i varje takt, placerade så att ljudet toppar på själva klippet.

## AI-etikett

Material som är genererat märks med "AI-genererad" uppe till vänster, så länge det visas. Etiketten kan bara tas bort när **alla** klipp är markerade som egna (`--own`). Det gäller både kommandot och motorn (`renderMontage`).

## Begränsningar

- Taktdetekteringen är gjord för musik med tydlig bas (dans, hiphop, pop). Fri jazz eller ambient ger låg säkerhet.
- Ramper ser bäst ut på klipp med rörelse. På stilla klipp syns de knappt.
- Klippvalet är regelstyrt, inte "smakstyrt": ordningen är den du anger. Vill du ha produkten i första bilden, lägg det klippet först.
- Musik och ljudeffekter från Artlist kan sökas och hämtas i en session med Claude (inte i GitHub Actions). Kontrollera licensvillkoren för reklam innan publicering.
- Text på produkter i genererade klipp kan vara oläslig. Använd `product verify` på klippen först.

## I koden

`FfmpegMontageRenderer` (`src/montage/render.ts`) implementerar `MontageRenderer`. Delarna kan användas var för sig: `detectBeats` (`beats.ts`), `planMontage` (`plan.ts`), kortritningen (`cards.ts`). `engine.createMontage` renderar och sparar resultatet som en video-tillgång.
