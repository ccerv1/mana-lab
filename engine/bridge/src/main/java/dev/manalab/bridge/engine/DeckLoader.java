package dev.manalab.bridge.engine;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;

import com.google.gson.JsonArray;
import com.google.gson.JsonObject;

import dev.manalab.bridge.protocol.RpcException;
import forge.deck.CardPool;
import forge.deck.Deck;
import forge.deck.DeckFormat;
import forge.deck.DeckSection;
import forge.deck.io.DeckSerializer;
import forge.item.PaperCard;
import forge.util.FileSection;

/** Parses Forge {@code .dck} text and asks Forge whether the deck is usable. */
public final class DeckLoader {
    private DeckLoader() {}

    public static Deck parse(final String dckText) throws RpcException {
        if (dckText == null || dckText.isBlank()) {
            throw new RpcException(RpcException.DECK_INVALID, "Deck text is empty");
        }
        final List<String> lines = new ArrayList<>(Arrays.asList(dckText.split("\\R")));
        final Map<String, List<String>> sections = FileSection.parseSections(lines);
        final Deck deck = DeckSerializer.fromSections(sections);
        if (deck == null) {
            throw new RpcException(RpcException.DECK_INVALID, "Not a Forge deck file (missing [metadata] Name=...)");
        }
        deck.getMain(); // force the deferred sections to resolve against the card database
        return deck;
    }

    /** Validation report. Card legality and format conformance are Forge's verdicts. */
    public static JsonObject validate(final Deck deck) {
        final JsonObject report = new JsonObject();
        report.addProperty("name", deck.getName());
        final JsonArray cards = new JsonArray();
        final JsonArray unsupported = new JsonArray();
        final JsonArray problems = new JsonArray();
        int main = 0;
        int side = 0;
        for (final Map.Entry<DeckSection, CardPool> part : deck) {
            for (final Map.Entry<PaperCard, Integer> e : part.getValue()) {
                final PaperCard pc = e.getKey();
                final boolean isUnsupported = pc.getRules() == null || pc.getRules().isUnsupported();
                final JsonObject c = new JsonObject();
                c.addProperty("section", part.getKey() == DeckSection.Main ? "main"
                        : part.getKey() == DeckSection.Sideboard ? "sideboard" : part.getKey().name().toLowerCase());
                c.addProperty("quantity", e.getValue());
                c.addProperty("name", pc.getName());
                c.addProperty("setCode", pc.getEdition());
                c.addProperty("collectorNumber", pc.getCollectorNumber());
                c.addProperty("supported", !isUnsupported);
                cards.add(c);
                if (isUnsupported) {
                    unsupported.add(pc.getName());
                }
                if (part.getKey() == DeckSection.Main) {
                    main += e.getValue();
                } else if (part.getKey() == DeckSection.Sideboard) {
                    side += e.getValue();
                }
            }
        }
        if (!unsupported.isEmpty()) {
            problems.add("Forge does not implement: " + String.join(", ", unsupported.asList().stream().map(j -> j.getAsString()).toList()));
        }
        final String conformance = DeckFormat.Constructed.getDeckConformanceProblem(deck);
        if (conformance != null) {
            problems.add(conformance);
        }
        report.addProperty("mainCount", main);
        report.addProperty("sideboardCount", side);
        report.addProperty("valid", problems.isEmpty());
        report.add("problems", problems);
        report.add("unsupportedCards", unsupported);
        report.add("cards", cards);
        report.addProperty("format", "Constructed");
        return report;
    }
}
