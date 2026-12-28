/**
 * Core Reference — Target user personas (P1-P5) guiding prompt reasoning and E2E QA.
 */
import type { RecommendationRequest } from "./schemas.js";

export type PersonaId = "P1" | "P2" | "P3" | "P4" | "P5";

export interface UserPersona {
  id: PersonaId;
  name: string;
  description: string;
  primaryGoals: string;
  keySignals: readonly string[];
  sampleQuery: Partial<RecommendationRequest>;
}

/**
 * [1] Target user personas (P1-P5) guiding preference UX, LLM prompt reasoning, and E2E QA.
 */
export const TARGET_PERSONAS: readonly UserPersona[] = [
  {
    id: "P1",
    name: "Budget-Conscious Quick Diner",
    description: "Seeks fast, affordable meals (<= INR 500 for two) with online ordering.",
    primaryGoals: "Low cost, quick turnaround, reliable everyday ratings",
    keySignals: ["cost_for_two", "Quick Bites", "online_order", "review_highlights"],
    sampleQuery: {
      location: "Indiranagar",
      budget: "low",
      cuisines: ["South Indian"],
      preferences: "quick service, online order",
      online_order: true,
    },
  },
  {
    id: "P2",
    name: "Family Dinner Planner",
    description:
      "Needs comfortable seating, strong ratings (>= 4.0), medium spend, and reservations.",
    primaryGoals: "Group/family friendliness, proven popularity, moderate budget",
    keySignals: ["Casual Dining", "Buffet", "book_table", "votes", "rating"],
    sampleQuery: {
      location: "Koramangala",
      budget: "medium",
      cuisines: ["Italian"],
      min_rating: 4.0,
      preferences: "family-friendly, table booking",
      book_table: true,
    },
  },
  {
    id: "P3",
    name: "Date-Night / Fine-Dining Seeker",
    description: "Prioritizes ambiance, top ratings (>= 4.3), high budget, and table booking.",
    primaryGoals: "Memorable ambiance, upscale dining, table reservation",
    keySignals: ["Fine Dining", "Lounge", "book_table", "review_highlights"],
    sampleQuery: {
      location: "Bangalore",
      budget: "high",
      min_rating: 4.3,
      preferences: "romantic ambiance",
      book_table: true,
    },
  },
  {
    id: "P4",
    name: "Dish & Cafe Explorer",
    description: "Explores specific dishes, coffee, or desserts in lively neighborhoods.",
    primaryGoals: "Dish-level relevance, cafe vibe, curated menu highlights",
    keySignals: ["dish_liked", "cuisines", "Cafe", "review_highlights"],
    sampleQuery: {
      location: "Jayanagar",
      budget: "medium",
      cuisines: ["Cafe"],
      preferences: "pasta, coffee, desserts",
    },
  },
  {
    id: "P5",
    name: "Out-of-City / Unfamiliar Visitor",
    description:
      "Enters broad city names, unsupported cities (e.g., Delhi), or conflicting filters.",
    primaryGoals: "Clear geographic guidance and graceful filter relaxation without hallucinations",
    keySignals: ["location", "city_zone", "applied_relaxations"],
    sampleQuery: {
      location: "Delhi",
      budget: "medium",
      cuisines: ["North Indian"],
    },
  },
] as const;
