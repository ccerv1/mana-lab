package dev.manalab.bridge.engine;

import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;

import dev.manalab.bridge.protocol.RpcException;
import forge.StaticData;
import forge.card.CardEdition;
import forge.card.CardRules;
import forge.card.CardType;
import forge.card.ColorSet;
import forge.card.ICardFace;
import forge.card.mana.ManaCost;
import forge.deck.DeckFormat;
import forge.item.PaperCard;

/**
 * Exports Forge's card database as descriptive metadata for Mana Lab's local catalog (search,
 * collection, deck analysis). Everything here is read from Forge's own card data; nothing is used
 * to play games.
 *
 * <p>"apis" lists the ability types in a card's script (Counter, Destroy, DealDamage, Draw, ...),
 * which Mana Lab uses for lightweight role tags. "mana" summarizes what the card's mana abilities
 * can produce, so analysis can tell lands that make mana from lands that do not (Maze of Ith,
 * Bazaar of Baghdad) and spot mana rocks, mana creatures and rituals.</p>
 */
public final class CatalogExporter {
    private static final Pattern API = Pattern.compile("(?:^|\\|)\\s*(SP|AB|DB)\\$\\s*([A-Za-z]+)");
    private static final Pattern PRODUCED = Pattern.compile("Produced\\$\\s*([^|]+)");
    private static final Pattern ORIGIN = Pattern.compile("Origin\\$\\s*([A-Za-z,]+)");
    private static final Pattern DESTINATION = Pattern.compile("Destination\\$\\s*([A-Za-z]+)");
    private static final String[] BASIC_TYPES = {"Plains", "Island", "Swamp", "Mountain", "Forest"};
    private static final char[] BASIC_COLORS = {'W', 'U', 'B', 'R', 'G'};

    private List<CardRules> cards;

    private synchronized List<CardRules> cards() throws RpcException {
        if (cards == null) {
            final Set<String> seen = new LinkedHashSet<>();
            final List<CardRules> out = new ArrayList<>();
            for (final PaperCard pc : StaticData.instance().getCommonCards().getUniqueCards()) {
                final CardRules r = pc.getRules();
                if (r != null && !r.isUnsupported() && seen.add(r.getName())) {
                    out.add(r);
                }
            }
            if (out.size() < 1000) {
                throw new RpcException(RpcException.UNSUPPORTED,
                        "The card database was loaded lazily (" + out.size() + " cards). Start this engine with lazyCardScripts=false to export the catalog.");
            }
            out.sort(Comparator.comparing(CardRules::getName));
            cards = out;
        }
        return cards;
    }

    public JsonObject page(final int offset, final int limit) throws RpcException {
        final List<CardRules> all = cards();
        final JsonObject o = new JsonObject();
        o.addProperty("total", all.size());
        o.addProperty("offset", offset);
        final JsonArray arr = new JsonArray();
        for (int i = offset; i < Math.min(all.size(), offset + limit); i++) {
            arr.add(card(all.get(i)));
        }
        o.add("cards", arr);
        return o;
    }

    public JsonObject sets() {
        final JsonArray arr = new JsonArray();
        final SimpleDateFormat iso = new SimpleDateFormat("yyyy-MM-dd", Locale.ROOT);
        for (final CardEdition e : StaticData.instance().getEditions()) {
            final JsonObject s = new JsonObject();
            s.addProperty("code", e.getCode());
            s.addProperty("name", e.getName());
            s.addProperty("releaseDate", e.getDate() == null ? null : iso.format(e.getDate()));
            s.addProperty("type", e.getType() == null ? null : e.getType().name().toLowerCase(Locale.ROOT));
            s.addProperty("scryfallCode", e.getScryfallCode());
            arr.add(s);
        }
        final JsonObject o = new JsonObject();
        o.add("sets", arr);
        return o;
    }

    private static String colors(final ColorSet cs) {
        final StringBuilder sb = new StringBuilder();
        if (cs != null) {
            if (cs.hasWhite()) sb.append('W');
            if (cs.hasBlue()) sb.append('U');
            if (cs.hasBlack()) sb.append('B');
            if (cs.hasRed()) sb.append('R');
            if (cs.hasGreen()) sb.append('G');
        }
        return sb.toString();
    }

    private static String cost(final ManaCost c) {
        return c == null || c.isNoCost() ? null : c.toString();
    }

    private JsonObject card(final CardRules r) {
        final JsonObject c = new JsonObject();
        c.addProperty("name", r.getName());
        final String split = r.getSplitType() == null ? "none" : r.getSplitType().name().toLowerCase(Locale.ROOT);
        c.addProperty("layout", "none".equals(split) ? "normal" : split);
        c.addProperty("manaCost", cost(r.getManaCost()));
        c.addProperty("manaValue", r.getManaCost() == null || r.getManaCost().isNoCost() ? 0 : r.getManaCost().getCMC());
        c.addProperty("colors", colors(r.getColor()));
        c.addProperty("colorIdentity", colors(r.getColorIdentity()));
        final CardType t = r.getType();
        c.addProperty("typeLine", t == null ? null : t.toString());
        c.addProperty("oracleText", r.getOracleText());
        c.addProperty("power", r.getPower());
        c.addProperty("toughness", r.getToughness());
        c.addProperty("isLand", t != null && t.isLand());
        c.addProperty("isBasicLand", t != null && t.isBasicLand());
        c.addProperty("isCreature", t != null && t.isCreature());
        // Forge's own hint (AI:RemoveDeck:All): its AI cannot play the card well.
        c.addProperty("aiPlayable", r.getAiHints() == null || !r.getAiHints().getRemAIDecks());

        final JsonArray faces = new JsonArray();
        final Set<String> apis = new TreeSet<>();
        final Set<String> keywords = new TreeSet<>();
        final StringBuilder produced = new StringBuilder();
        boolean anyColor = false;
        boolean tapAbility = false;
        boolean spellMana = false;
        boolean conditional = false;
        for (final ICardFace f : r.getAllFaces()) {
            if (f == null) continue;
            final JsonObject fj = new JsonObject();
            fj.addProperty("name", f.getName());
            fj.addProperty("manaCost", cost(f.getManaCost()));
            fj.addProperty("typeLine", f.getType() == null ? null : f.getType().toString());
            fj.addProperty("oracleText", f.getOracleText());
            fj.addProperty("power", f.getPower());
            fj.addProperty("toughness", f.getToughness());
            faces.add(fj);
            for (final String k : f.getKeywords()) {
                keywords.add(k.split("[:|]")[0].trim());
            }
            final List<String> scripts = new ArrayList<>();
            f.getAbilities().forEach(scripts::add);
            f.getTriggers().forEach(scripts::add);
            f.getStaticAbilities().forEach(scripts::add);
            for (final Map.Entry<String, String> v : f.getVariables()) {
                scripts.add(v.getValue());
            }
            for (final String s : scripts) {
                final Matcher m = API.matcher(s);
                while (m.find()) {
                    final String api = m.group(2);
                    apis.add(api);
                    if (api.startsWith("ChangeZone")) {
                        // where cards move: Battlefield>Hand (bounce), Library>Hand (tutor), Battlefield>Exile, ...
                        final Matcher o = ORIGIN.matcher(s);
                        final Matcher d = DESTINATION.matcher(s);
                        if (d.find()) {
                            apis.add(api + ":" + (o.find() ? o.group(1).split(",")[0] : "Any") + ">" + d.group(1));
                        }
                    }
                    if ("ManaReflected".equals(api)) {
                        // e.g. Fellwar Stone: colors depend on other permanents
                        anyColor = true;
                        conditional = true;
                        if ("AB".equals(m.group(1)) && s.matches("(?s).*Cost\\$[^|]*\\bT\\b.*")) tapAbility = true;
                    }
                    if ("Mana".equals(api)) {
                        if ("SP".equals(m.group(1))) spellMana = true;
                        if ("AB".equals(m.group(1)) && s.matches("(?s).*Cost\\$[^|]*\\bT\\b.*")) tapAbility = true;
                        final Matcher p = PRODUCED.matcher(s);
                        if (p.find()) {
                            // e.g. "B", "W W", "Combo W U", "Combo Any", "Chosen"
                            for (final String token : p.group(1).trim().split("[\\s,]+")) {
                                if (token.contains("Any") || token.contains("Chosen")) {
                                    anyColor = true;
                                    conditional |= token.contains("Chosen");
                                } else if (token.length() == 1 && "WUBRGC".contains(token) && produced.indexOf(token) < 0) {
                                    produced.append(token);
                                }
                            }
                        }
                    }
                }
            }
            if (f.getType() != null) {
                for (int i = 0; i < BASIC_TYPES.length; i++) {
                    if (f.getType().hasSubtype(BASIC_TYPES[i]) && produced.indexOf(String.valueOf(BASIC_COLORS[i])) < 0) {
                        produced.append(BASIC_COLORS[i]);
                    }
                }
            }
        }
        c.add("faces", faces);
        final JsonArray apiArr = new JsonArray();
        apis.forEach(apiArr::add);
        c.add("apis", apiArr);
        final JsonArray kwArr = new JsonArray();
        keywords.forEach(kwArr::add);
        c.add("keywords", kwArr);

        final JsonObject mana = new JsonObject();
        final String producedSorted = sortWubrgc(produced.toString());
        mana.addProperty("produces", anyColor ? "any" : producedSorted);
        mana.addProperty("tapAbility", tapAbility || (t != null && t.isLand() && !producedSorted.isEmpty()));
        mana.addProperty("ritual", spellMana);
        mana.addProperty("conditional", conditional);
        c.add("mana", mana);

        final PaperCard any = StaticData.instance().getCommonCards().getCard(r.getName());
        if (any != null) {
            if (DeckFormat.canHaveAnyNumberOf(any)) {
                c.addProperty("copyLimit", "any");
            } else {
                final Integer n = DeckFormat.canHaveSpecificNumberInDeck(any);
                c.addProperty("copyLimit", n == null ? null : String.valueOf(n));
            }
        }

        final JsonArray printings = new JsonArray();
        final Set<String> seenPrintings = new LinkedHashSet<>();
        for (final PaperCard pc : StaticData.instance().getCommonCards().getAllCards(r.getName())) {
            final String key = pc.getEdition() + "|" + pc.getCollectorNumber();
            if (!seenPrintings.add(key)) continue;
            final JsonObject p = new JsonObject();
            p.addProperty("setCode", pc.getEdition());
            p.addProperty("collectorNumber", pc.getCollectorNumber());
            p.addProperty("rarity", pc.getRarity() == null ? null : pc.getRarity().getLongName());
            p.addProperty("artist", pc.getArtist());
            printings.add(p);
        }
        c.add("printings", printings);
        return c;
    }

    private static String sortWubrgc(final String s) {
        final StringBuilder out = new StringBuilder();
        for (final char ch : "WUBRGC".toCharArray()) {
            if (s.indexOf(ch) >= 0) out.append(ch);
        }
        return out.toString();
    }
}
