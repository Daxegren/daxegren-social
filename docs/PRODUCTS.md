# Produktbibliotek

Ett produktbibliotek ger motorn något att utgå från när ett inlägg handlar om något du säljer, till exempel en energidryck. Skrivaren får **bara** de fakta och påståenden du lagt in, och varje utkast **kontrolleras** mot dem innan du ser det.

## Vad som lagras

| Del | Innehåll |
|---|---|
| Produkt | namn, kort namn (slug), beskrivning, länk, vilket konto (brand) den hör till |
| Fakta | siffror skrivaren får använda, t.ex. `Koffein=180 mg`, `Volym=330 ml` |
| Godkända påståenden | t.ex. `Vegansk`, `Sockerfri` |
| Aldrig säga | påståenden som aldrig får förekomma |
| Rättighetsnotering | vem som äger namn, ansikten och logotyper på produkten |
| Material | foton, packshots, video, unboxing, logotyp (https-länk, `--rights-ok` när alla i bilden godkänt) |
| Omdömen | riktiga citat med källa. **Bara omdömen med godkännande (`--consent`) når skrivaren.** |

## Kontrollen

Varje utkast om en produkt får en lista med anmärkningar, som visas i gult i granskningsappen ("Kontrollera innan du godkänner"). Kontrollen blockerar aldrig, du bestämmer. Den letar efter:

- påståenden du listat under *Aldrig säga*
- risky påståenden: bota/behandla, garanterat, fettförbränning, viktnedgång, klinisk bevisad, rekommenderas av läkare, prestations-/muskel-/testosteronboost, "100 % naturlig/säker"
- siffror med enhet (mg, g, ml, kcal, %, kr, ...) som inte finns i faktalistan eller de godkända påståendena
- citat som inte är ett riktigt omdöme med godkännande

Ett utkast med anmärkningar **auto-godkänns aldrig**, även om kanalen står i `AUTO_APPROVE_CHANNELS`.

Kontrollen är ett skyddsnät, inte ett juridiskt godkännande. Den ersätter inte din egen läsning.

## Så gör du

Från mobilen: Actions → **Create or change a product**. Sedan **Generate drafts** eller **Carousel** med fältet *product*. I beställningsformuläret i appen finns ett val *Produkt*.

Från kommandoraden:

```bash
node dist/worker/main.js product set hypr-lila --name "HYPR Energidryck" \
  --facts "Koffein=180 mg|Volym=330 ml" --allow "Vegansk|Sockerfri" \
  --forbid "ersätter sömn|bäst på marknaden" --rights "Namnet på burken har okända användningsrättigheter"
node dist/worker/main.js product asset hypr-lila packshot https://example.com/burk.jpg --rights-ok
node dist/worker/main.js product review add hypr-lila --quote "Ordagrant citat" --author Anna --source Trustpilot --consent
node dist/worker/main.js product check hypr-lila "Text att kontrollera"
node dist/worker/main.js generate "Burken i showrummet" --channels instagram --product hypr-lila
```

## Regler som gäller

- Riktiga omdömen citeras ordagrant med källa och med författarens godkännande.
- Inga påhittade omdömen, och inga hälso- eller effektpåståenden.
- AI-genererade presentatörer märks tydligt som AI.
- Namn och ansikten på produkten (t.ex. en person tryckt på burken) kräver bekräftade rättigheter innan du publicerar.
