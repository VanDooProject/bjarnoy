import { ref } from 'vue';

// The landing page's onboarding step tray (OnboardingChecklist.vue's `.steps`): how far up from the viewport's
// bottom edge it reaches, in px (its own `bottom` offset plus its height), or 0 while it isn't mounted. A shared
// singleton like hudBarHeight.ts's `hudBarHeightPx`: OnboardingChecklist measures and writes it, LandingView
// keeps the preview island clear of it.
export const stepTrayReachPx = ref(0);
