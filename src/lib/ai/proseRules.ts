// src/lib/ai/proseRules.ts
// Style rules shared by every prompt that writes story prose, so a scene and
// the intro before it cannot follow different ones.

// Reported by a reader comparing models: "stairs don't feel or complain".
// Plain sounds stay allowed on purpose. A creaking stair is a fact in a
// stealth scene; a complaining one is the author being clever.
export const NO_PERSONIFICATION_RULE = `OBJECTS ARE OBJECTS: never give things, buildings, weather or places human feelings, intentions, speech or manners. Stairs do not complain, groan, protest or stay silent for someone; a house does not wait; darkness does not swallow; the wind does not whisper; a lamp does not refuse. State the physical fact instead: "The third stair creaks." "The lamp goes out." If text you are continuing from does this, do not carry it on. Creatures, spirits and machines that really are alive or aware in this world are exempt.`
