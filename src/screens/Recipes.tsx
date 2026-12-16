import { memo, useEffect, useState } from 'react';
import { deleteRecipe, restoreRecipe, setFavourite } from '../data/actions';
import { useStore, useStoreHandle, useUi } from '../data/context';
import { useLibrary } from '../data/hooks';
import { filterHeads } from '../domain/recipe';
import { Rational, parseQuantity } from '../domain/rational';
import type { RecipeHead } from '../domain/types';
import { formatRecipeAmount } from '../domain/units';
import { NeutralLines } from '../ui/Art';
import { Dialog, EditLink, Meta, PageTitle, Stepper } from '../ui/components';
import { IconChevronLeft, IconHeart, IconPlus, IconSearch, IconTrash } from '../ui/icons';
import { useLayout, type Layout } from '../ui/layout';
import { back, navigate, useLocation } from '../ui/router';

export function Recipes({ selectedId }: { selectedId: string | null }) {
  const layout = useLayout();
  const { query } = useLocation();
  const pushed = layout === 'phone' || layout === 'folded' || layout === 'landscape';
  const detail = selectedId ? (
    <RecipeDetail
      key={selectedId + (query.get('v') ?? '')}
      recipeId={selectedId}
      versionId={query.get('v')}
      plannedServings={Number(query.get('s')) || null}
      layout={layout}
      showBack={pushed}
    />
  ) : null;
  if (pushed && detail) return <div className="page recipe-page">{detail}</div>;
  if (layout === 'split')
    return (
      <div className="page two-pane recipes-split">
        <div className="pane">
          <Library selectedId={selectedId} layout={layout} />
        </div>
        <div className="pane detail-pane">{detail ?? <p className="placeholder">Select a recipe to see its ingredients and method.</p>}</div>
      </div>
    );
  return (
    <div className="page">
      <Library selectedId={selectedId} layout={layout} />
      {detail && <div className="detail-below">{detail}</div>}
    </div>
  );
}

function Library({ selectedId, layout }: { selectedId: string | null; layout: Layout }) {
  const store = useStore();
  const { heads, deleted } = useLibrary();
  const { recipeQuery, setRecipeQuery } = useUi();
  const shown = filterHeads(heads, recipeQuery);
  const grid = layout === 'landscape' || layout === 'tablet';
  return (
    <section className="library" aria-labelledby="lib-title" data-testid="library">
      <header className="page-head">
        <PageTitle id="lib-title" count={heads.length}>
          Recipes
        </PageTitle>
        <button type="button" className="pill-btn primary" onClick={() => navigate('/recipes/new')}>
          <IconPlus size={20} /> Add recipe
        </button>
      </header>
      <label className="search">
        <IconSearch size={20} />
        <span className="visually-hidden">Search recipes</span>
        <input type="search" placeholder="Search by name or ingredient" value={recipeQuery} onChange={(e) => setRecipeQuery(e.target.value)} autoComplete="off" enterKeyHint="search" />
      </label>
      {!store.libraryReady && heads.length === 0 ? (
        <p className="muted-text">{store.isOffline() ? 'Recipes aren’t available offline on this phone yet.' : 'Loading recipes…'}</p>
      ) : heads.length === 0 ? (
        <div className="empty">
          <h2 className="section-title">No recipes yet</h2>
          <p>Add the dishes you cook together. They’re shared with your partner straight away.</p>
          <button type="button" className="pill-btn primary" onClick={() => navigate('/recipes/new')}>
            <IconPlus size={20} /> Add recipe
          </button>
        </div>
      ) : shown.length === 0 ? (
        <div className="empty" role="status">
          <p>No recipes match “{recipeQuery}”.</p>
          <button type="button" className="pill-btn soft" onClick={() => setRecipeQuery('')}>
            Clear search
          </button>
        </div>
      ) : (
        <ul className={`recipe-list${grid ? ' grid' : ''}`}>
          {shown.map((h) => (
            <RecipeRow key={h.id} head={h} selected={h.id === selectedId} fav={store.favourites.get(h.id) === true} compactMeta={grid} />
          ))}
        </ul>
      )}
      {deleted.length > 0 && (
        <button type="button" className="text-btn" onClick={() => navigate('/settings/deleted')}>
          Recently deleted ({deleted.length})
        </button>
      )}
    </section>
  );
}

/** 8d: rows only re-render when their own props change (head object, selection, favourite). */
const RecipeRow = memo(function RecipeRow({ head, selected, fav, compactMeta }: { head: RecipeHead; selected: boolean; fav: boolean; compactMeta: boolean }) {
  const store = useStoreHandle();
  return (
    <li className={`recipe-row${selected ? ' selected' : ''}`} data-testid="recipe-row">
      <a
        href={`/recipes/${head.id}`}
        className="recipe-row-link"
        aria-current={selected ? 'true' : undefined}
        onClick={(e) => {
          e.preventDefault();
          navigate(`/recipes/${head.id}`);
        }}
      >
        <span className="recipe-name">{head.name}</span>
        <Meta minutes={head.minutes} ingredients={head.ingredientCount} servings={compactMeta ? undefined : head.servings} />
      </a>
      <button
        type="button"
        className={`heart${fav ? ' on' : ''}`}
        aria-pressed={fav}
        aria-label={`Favourite ${head.name}`}
        onClick={() => setFavourite(store, head.id, !fav)}
      >
        <IconHeart filled={fav} size={22} />
      </button>
    </li>
  );
});

function scaled(qty: string | null, unit: string, text: string | null, factor: Rational): string {
  const q = qty ? parseQuantity(qty) : null;
  return formatRecipeAmount(q ? q.mul(factor) : null, unit, text);
}

export function RecipeDetail({
  recipeId,
  versionId,
  plannedServings,
  layout,
  showBack,
}: {
  recipeId: string;
  versionId: string | null;
  plannedServings: number | null;
  layout: Layout;
  showBack: boolean;
}) {
  const store = useStore();
  const { showToast } = useUi();
  const head = store.heads.get(recipeId);
  const vid = versionId ?? head?.currentVersionId ?? null;
  const version = vid ? store.versions.get(vid) : undefined;
  const vStatus = vid ? store.versionStatus.get(vid) : undefined;
  const [preview, setPreview] = useState<number | null>(plannedServings);
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => {
    if (vid) void store.ensureVersion(vid);
  }, [store, vid]);

  if (!version) {
    return (
      <div className="detail">
        {showBack && <BackButton />}
        <p className="muted-text" role="status">
          {vStatus === 'unavailable' ? 'This recipe isn’t available offline yet.' : vStatus === 'missing' || (!head && store.libraryReady) ? 'Recipe not found.' : 'Loading…'}
        </p>
      </div>
    );
  }
  const servings = preview ?? version.servings;
  const factor = Rational.of(servings, version.servings);
  const isOlder = !!head && head.currentVersionId !== version.id;
  const split = layout === 'landscape' || layout === 'tablet' || layout === 'split';

  return (
    <article className={`detail${split ? ' split' : ''}`} aria-labelledby="detail-title" data-testid="recipe-detail">
      <header className="detail-head">
        <NeutralLines />
        {showBack && <BackButton />}
        <div className="detail-head-text">
          <h1 id="detail-title" className="detail-title" tabIndex={-1} data-autofocus>
            {version.name}
          </h1>
          <Meta minutes={version.minutes} servings={version.servings} />
        </div>
        {!isOlder && !head?.deleted && <EditLink onClick={() => navigate(`/recipes/${recipeId}/edit`)} />}
      </header>
      {isOlder && (
        <div className="notice" role="note">
          <strong>Planned version.</strong> This meal uses the recipe as it was when planned; the library recipe has changed since.{' '}
          <button type="button" className="text-btn inline" onClick={() => navigate(`/recipes/${recipeId}`)}>
            View current recipe
          </button>
        </div>
      )}
      {head?.deleted && (
        <div className="notice" role="note">
          This recipe is in Recently Deleted.{' '}
          <button
            type="button"
            className="text-btn inline"
            onClick={() => {
              const undo = restoreRecipe(store, head);
              showToast(`Restored ${head.name}`, undo);
            }}
          >
            Restore
          </button>
        </div>
      )}
      <div className="servings-preview">
        <span id="prev-label">{plannedServings ? 'Planned servings' : 'Preview servings'}</span>
        <Stepper value={servings} onChange={setPreview} label="Servings" />
        {servings !== version.servings && <span className="muted-text small">Recipe makes {version.servings}</span>}
      </div>
      <div className="detail-body">
        <section aria-labelledby="ing-title">
          <h2 id="ing-title" className="section-title">
            Ingredients
          </h2>
          <ul className="ing-list">
            {version.ingredients.map((i) => (
              <li key={i.id}>
                <span>{i.name}</span>
                <span className="amt">{scaled(i.qty, i.unit, i.text, factor)}</span>
              </li>
            ))}
          </ul>
        </section>
        <section aria-labelledby="method-title">
          <h2 id="method-title" className="section-title">
            Method
          </h2>
          <ol className="method-list">
            {version.steps.map((s, i) => (
              <li key={i}>
                <span className="step-num" aria-hidden="true">
                  {i + 1}
                </span>
                <span>{s}</span>
              </li>
            ))}
          </ol>
        </section>
      </div>
      {!isOlder && head && !head.deleted && (
        <div className="detail-foot">
          <button type="button" className="text-btn danger" onClick={() => setConfirmDelete(true)}>
            <IconTrash size={18} /> Delete recipe
          </button>
        </div>
      )}
      <Dialog
        open={confirmDelete}
        onClose={() => setConfirmDelete(false)}
        title={`Delete ${version.name}?`}
        actions={
          <>
            <button type="button" className="text-btn" onClick={() => setConfirmDelete(false)}>
              Cancel
            </button>
            <button
              type="button"
              className="pill-btn danger"
              onClick={() => {
                if (!head) return;
                const undo = deleteRecipe(store, head);
                setConfirmDelete(false);
                showToast(`Moved ${head.name} to Recently Deleted`, undo);
                navigate('/recipes', { replace: true });
              }}
            >
              Delete
            </button>
          </>
        }
      >
        <p>It moves to Recently Deleted, where either of you can restore it. Planned meals keep their saved version.</p>
      </Dialog>
    </article>
  );
}

function BackButton() {
  return (
    <button type="button" className="round-btn back-btn" aria-label="Back to recipes" onClick={() => back('/recipes')}>
      <IconChevronLeft />
    </button>
  );
}
