import { codeReview } from "./code-review.js";
import { componentQualityReview } from "./component-quality.js";
import { ponytailReview } from "./ponytail.js";
import { superpowersReview } from "./superpowers.js";
import { uiQaReview } from "./ui-qa.js";
export const builtInReviewAdapters = [
    [superpowersReview, "Independent Requirements Review", "Review workflow", "Prepares a Superpowers review of the committed change against its requirements and normalizes its findings.", "Judgment-based"],
    [ponytailReview, "Implementation Simplicity Review", "Review workflow", "Prepares a Ponytail review for unnecessary complexity and normalizes its findings.", "Judgment-based"],
    [uiQaReview, "Rendered Interface QA", "Review workflow", "Prepares a review of rendered interface behavior and visual quality and normalizes its findings.", "Judgment-based"],
    [componentQualityReview, "UI Component Quality Review", "Review workflow", "Prepares the Component Quality workflow for one UI component and normalizes its findings.", "Judgment-based"],
    [codeReview, "GitHub Pull Request Review", "Review workflow", "Prepares the Code Review skill for a GitHub pull request and normalizes its findings.", "Judgment-based"],
];
export const reviewAdapters = new Map(builtInReviewAdapters.map(([adapter]) => [adapter.id, adapter]));
