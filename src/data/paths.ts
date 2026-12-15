import { collection, doc, type Firestore } from 'firebase/firestore';

/** The single fixed household. */
export const HOUSEHOLD = 'shared';
const base = `households/${HOUSEHOLD}`;

export const paths = {
  household: (db: Firestore) => doc(db, base),
  recipes: (db: Firestore) => collection(db, `${base}/recipes`),
  recipe: (db: Firestore, id: string) => doc(db, `${base}/recipes/${id}`),
  versions: (db: Firestore) => collection(db, `${base}/recipeVersions`),
  version: (db: Firestore, id: string) => doc(db, `${base}/recipeVersions/${id}`),
  favourites: (db: Firestore) => collection(db, `${base}/favourites`),
  favourite: (db: Firestore, recipeId: string) => doc(db, `${base}/favourites/${recipeId}`),
  meals: (db: Firestore) => collection(db, `${base}/meals`),
  meal: (db: Firestore, id: string) => doc(db, `${base}/meals/${id}`),
  shopItems: (db: Firestore) => collection(db, `${base}/shopItems`),
  shopItem: (db: Firestore, id: string) => doc(db, `${base}/shopItems/${id}`),
  shopExtras: (db: Firestore) => collection(db, `${base}/shopExtras`),
  shopExtra: (db: Firestore, id: string) => doc(db, `${base}/shopExtras/${id}`),
  usage: (db: Firestore) => doc(db, `${base}/status/usage`),
};

export const mealId = (dateKey: string, slot: string) => `${dateKey}_${slot}`;
