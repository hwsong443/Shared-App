// Synthetic demo fixtures. No real people, households or data.
// Used by the demo seed script, unit tests and browser tests.

export const DEMO_PROJECT_ID = 'demo-meal-planner';
export const HOUSEHOLD_ID = 'shared';
export const DEMO_TIME_ZONE = 'Europe/London';
/** Screenshot/test date: Tuesday 15 December 2026 in the household zone. */
export const FIXTURE_DATE = '2026-12-15';

export const DEMO_USERS = [
  { uid: 'demo-user-alex', email: 'alex@example.com', password: 'demo-pass-2026', displayName: 'Alex' },
  { uid: 'demo-user-sam', email: 'sam@example.com', password: 'demo-pass-2026', displayName: 'Sam' },
];
/** Signed-in but NOT authorised — used to prove access control. */
export const OUTSIDER = { uid: 'demo-user-outsider', email: 'outsider@example.com', password: 'demo-pass-2026', displayName: 'Outsider' };

const ing = (id, name, qty, unit, text = null) => ({ id, name, qty, unit, text });

export const RECIPES = [
  {
    id: 'rcp-burrata-toast',
    versionId: 'ver-burrata-toast-1',
    name: 'Burrata toast',
    servings: 2,
    minutes: 10,
    favourite: false,
    ingredients: [
      ing('i1', 'Cherry tomatoes', '150', 'g'),
      ing('i2', 'Burrata', '1', 'ball'),
      ing('i3', 'Basil', '1/2', 'bunch'),
      ing('i4', 'Sourdough', '2', 'slice'),
    ],
    steps: [
      'Toast the sourdough slices until golden at the edges.',
      'Halve the cherry tomatoes and season them with a pinch of salt and a little olive oil.',
      'Tear the burrata over the toast, then spoon over the tomatoes and scatter with basil leaves.',
    ],
  },
  {
    id: 'rcp-chicken-tacos',
    versionId: 'ver-chicken-tacos-1',
    name: 'Chicken tacos',
    servings: 2,
    minutes: 25,
    favourite: false,
    ingredients: [
      ing('i1', 'Chicken thighs', '300', 'g'),
      ing('i2', 'Corn tortillas', '6', 'piece'),
      ing('i3', 'Red onion', '1', 'whole'),
      ing('i4', 'Lime', '1', 'whole'),
      ing('i5', 'Coriander', '1/2', 'bunch'),
      ing('i6', 'Soured cream', '100', 'ml'),
      ing('i7', 'Smoked paprika', '1', 'tsp'),
    ],
    steps: [
      'Slice the chicken thighs into strips and toss with the smoked paprika and a pinch of salt.',
      'Finely slice the red onion and squeeze over half the lime juice to quick-pickle.',
      'Fry the chicken in a hot pan for 8–10 minutes until cooked through.',
      'Warm the tortillas, then fill with chicken, onion, soured cream and coriander. Serve with lime wedges.',
    ],
  },
  {
    id: 'rcp-lemon-orzo',
    versionId: 'ver-lemon-orzo-1',
    name: 'Lemon orzo',
    servings: 2,
    minutes: 15,
    favourite: true,
    ingredients: [
      ing('i1', 'Orzo', '160', 'g'),
      ing('i2', 'Lemon', '1', 'whole'),
      ing('i3', 'Baby spinach', '80', 'g'),
      ing('i4', 'Feta', '60', 'g'),
    ],
    steps: [
      'Boil the orzo until tender, then drain.',
      'Wilt the spinach with the lemon zest.',
      'Finish with lemon juice and feta.',
    ],
  },
  {
    id: 'rcp-pesto-rigatoni',
    versionId: 'ver-pesto-rigatoni-1',
    name: 'Pesto rigatoni',
    servings: 2,
    minutes: 20,
    favourite: true,
    ingredients: [
      ing('i1', 'Rigatoni', '200', 'g'),
      ing('i2', 'Pesto', '90', 'g'),
      ing('i3', 'Cherry tomatoes', '150', 'g'),
      ing('i4', 'Basil', '1/2', 'bunch'),
    ],
    steps: [
      'Cook the rigatoni in well-salted boiling water until al dente, saving a mugful of the water.',
      'Halve the cherry tomatoes and soften them in a warm pan for 2 minutes.',
      'Toss the pasta with the pesto, tomatoes and a splash of pasta water, then top with torn basil.',
    ],
  },
  {
    id: 'rcp-sesame-noodles',
    versionId: 'ver-sesame-noodles-1',
    name: 'Sesame noodles',
    servings: 2,
    minutes: 15,
    favourite: false,
    ingredients: [
      ing('i1', 'Egg noodles', '200', 'g'),
      ing('i2', 'Soy sauce', '2', 'tbsp'),
      ing('i3', 'Sesame oil', '1', 'tbsp'),
      ing('i4', 'Spring onions', '3', 'whole'),
      ing('i5', 'Cucumber', '1/2', 'whole'),
      ing('i6', 'Sesame seeds', '1', 'tbsp'),
    ],
    steps: [
      'Cook the noodles according to the packet, then rinse under cold water.',
      'Whisk the soy sauce and sesame oil together in a large bowl.',
      'Toss the noodles in the dressing with sliced spring onions and cucumber batons, then sprinkle with sesame seeds.',
    ],
  },
  {
    id: 'rcp-tomato-soup',
    versionId: 'ver-tomato-soup-1',
    name: 'Tomato soup',
    servings: 2,
    minutes: 35,
    favourite: true,
    ingredients: [
      ing('i1', 'Tomatoes', '800', 'g'),
      ing('i2', 'Onion', '1', 'whole'),
      ing('i3', 'Garlic', '2', 'clove'),
      ing('i4', 'Vegetable stock', '500', 'ml'),
      ing('i5', 'Olive oil', '2', 'tbsp'),
      ing('i6', 'Salt', null, '', 'to taste'),
    ],
    steps: [
      'Soften the chopped onion and garlic in the olive oil for 8 minutes.',
      'Add the roughly chopped tomatoes and stock, then simmer for 20 minutes.',
      'Blend until smooth and season with salt to taste.',
    ],
  },
];

/** Fixture A (demo default on 15 Dec): toast for lunch, rigatoni for dinner; basil + sourdough bought. */
export const FIXTURE_A = {
  dateKey: FIXTURE_DATE,
  meals: [
    { slot: 'lunch', recipeId: 'rcp-burrata-toast', servings: 2 },
    { slot: 'dinner', recipeId: 'rcp-pesto-rigatoni', servings: 2 },
  ],
  /** Purchases expressed as [ingredient name, merge dimension, canonical base amount]. */
  purchases: [
    ['basil', 'u:bunch', '1'],
    ['sourdough', 'u:slice', '2'],
  ],
};

/** Fixture B (separate state): toast only for lunch; the test then chooses Lemon orzo for dinner. */
export const FIXTURE_B = {
  dateKey: FIXTURE_DATE,
  meals: [{ slot: 'lunch', recipeId: 'rcp-burrata-toast', servings: 2 }],
};

/** Mirror of src/domain/shopping.ts itemDocId (kept in sync by a unit test). */
export function itemDocId(dateKey, key) {
  return `${dateKey}~${encodeURIComponent(key).replace(/\./g, '%2E').replace(/~/g, '%7E')}`;
}
