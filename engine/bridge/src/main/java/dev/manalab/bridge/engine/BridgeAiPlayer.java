package dev.manalab.bridge.engine;

import java.util.function.Function;

import forge.ai.LobbyPlayerAi;
import forge.ai.PlayerControllerAi;
import forge.game.Game;
import forge.game.player.Player;

/**
 * A Forge AI lobby player whose only difference from stock Forge is how it answers "who plays
 * first?" after winning the coin toss.
 *
 * <p>Stock Forge AI always chooses to play first, and within one {@code Match} the loser of the
 * previous game chooses. Experiments need balanced starting positions, so the experiment
 * configuration makes that choice (exactly as a human winning the toss would). All other AI
 * behaviour, and all rules, remain Forge's.</p>
 */
public final class BridgeAiPlayer extends LobbyPlayerAi {
    /** Given the game, returns the player who should start, or null to keep Forge's default. */
    private final Function<Game, Player> startingPlayerChoice;

    public BridgeAiPlayer(final String name, final String aiProfile, final Function<Game, Player> startingPlayerChoice) {
        super(name, null);
        if (aiProfile != null && !aiProfile.isBlank()) {
            setAiProfile(aiProfile);
        }
        this.startingPlayerChoice = startingPlayerChoice;
    }

    @Override
    public Player createIngamePlayer(final Game game, final int id) {
        final Player ai = new Player(getName(), game, id);
        final PlayerControllerAi controller = new PlayerControllerAi(game, ai, this) {
            @Override
            public Player chooseStartingPlayer(final boolean isFirstGame) {
                final Player chosen = startingPlayerChoice == null ? null : startingPlayerChoice.apply(game);
                return chosen != null ? chosen : super.chooseStartingPlayer(isFirstGame);
            }
        };
        ai.setFirstController(controller);
        return ai;
    }
}
