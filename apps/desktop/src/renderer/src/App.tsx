import { Layout } from './components/Layout';
import { useAppEvents } from './lib/events';
import { useRouter } from './lib/router';
import { CollectionPage } from './routes/CollectionPage';
import { DeckComparePage } from './routes/DeckComparePage';
import { DeckDetailPage } from './routes/DeckDetailPage';
import { DeckEditorPage } from './routes/DeckEditorPage';
import { DecksPage } from './routes/DecksPage';
import { ExperimentPage } from './routes/ExperimentPage';
import { HomePage } from './routes/HomePage';
import { LaboratoryPage } from './routes/LaboratoryPage';
import { NewExperimentPage } from './routes/NewExperimentPage';
import { NewOptimizationPage } from './routes/NewOptimizationPage';
import { OptimizationPage } from './routes/OptimizationPage';
import { OptimizePage } from './routes/OptimizePage';
import { PlayPage } from './routes/PlayPage';
import { ReplayPage } from './routes/ReplayPage';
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
    case 'deck-edit':
      return <DeckEditorPage key={route.deckId ?? 'new'} deckId={route.deckId} versionId={route.versionId} notice={route.notice} />;
    case 'deck-compare':
      return <DeckComparePage versionA={route.versionA} versionB={route.versionB} />;
    case 'lab':
      return <LaboratoryPage />;
    case 'new-experiment':
      return <NewExperimentPage deckAId={route.deckAId} deckVersionAId={route.deckVersionAId} />;
    case 'experiment':
      return <ExperimentPage key={route.experimentId} experimentId={route.experimentId} />;
    case 'optimize':
      return <OptimizePage />;
    case 'new-optimization':
      return <NewOptimizationPage deckId={route.deckId} versionId={route.versionId} />;
    case 'optimization':
      return <OptimizationPage key={route.optimizationId} optimizationId={route.optimizationId} />;
    case 'settings':
      return <SettingsPage />;
    case 'collection':
      return <CollectionPage />;
    case 'play':
      return <PlayPage />;
    case 'replay':
      return <ReplayPage key={`${route.kind}:${route.id}`} kind={route.kind} id={route.id} />;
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
