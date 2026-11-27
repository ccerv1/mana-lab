import { Layout } from './components/Layout';
import { useAppEvents } from './lib/events';
import { useRouter } from './lib/router';
import { DeckDetailPage } from './routes/DeckDetailPage';
import { DecksPage } from './routes/DecksPage';
import { ExperimentPage } from './routes/ExperimentPage';
import { HomePage } from './routes/HomePage';
import { LaboratoryPage } from './routes/LaboratoryPage';
import { NewExperimentPage } from './routes/NewExperimentPage';
import { PlaceholderPage } from './routes/PlaceholderPage';
import { SettingsPage } from './routes/SettingsPage';

function Screen() {
  const route = useRouter((s) => s.route);
  switch (route.name) {
    case 'home':
      return <HomePage />;
    case 'decks':
      return <DecksPage />;
    case 'deck':
      return <DeckDetailPage key={route.deckId} deckId={route.deckId} versionId={route.versionId} />;
    case 'lab':
      return <LaboratoryPage />;
    case 'new-experiment':
      return <NewExperimentPage deckAId={route.deckAId} deckVersionAId={route.deckVersionAId} />;
    case 'experiment':
      return <ExperimentPage key={route.experimentId} experimentId={route.experimentId} />;
    case 'settings':
      return <SettingsPage />;
    case 'collection':
      return (
        <PlaceholderPage title="Collection" phase="Phase 2">
          Record the physical cards you own, then build and optimize decks only from cards you actually have.
        </PlaceholderPage>
      );
    case 'play':
      return (
        <PlaceholderPage title="Play" phase="Phase 3">
          Play your decks against Forge's AI, watch AI-versus-AI games, or play hot-seat. The engine side already works; the battlefield is next.
        </PlaceholderPage>
      );
  }
}

export function App() {
  useAppEvents();
  return (
    <Layout>
      <Screen />
    </Layout>
  );
}
