package dev.manalab.bridge.game;

import forge.game.Game;
import forge.game.player.Player;
import forge.player.LobbyPlayerHuman;
import forge.player.PlayerControllerHuman;

/**
 * A human seat with a stock {@link PlayerControllerHuman}. The only change from Forge's
 * {@link LobbyPlayerHuman} is that the player name is used verbatim: Forge's desktop replaces the
 * word "human" in names with its saved player-name preference, which is empty here.
 */
final class BridgeHumanPlayer extends LobbyPlayerHuman {
    BridgeHumanPlayer(final String name) {
        super(name);
    }

    @Override
    public Player createIngamePlayer(final Game game, final int id) {
        final Player player = new Player(getName(), game, id);
        player.setFirstController(new PlayerControllerHuman(game, player, this));
        return player;
    }
}
