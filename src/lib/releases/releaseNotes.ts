// src/lib/releases/releaseNotes.ts
//
// What has changed, written for the people it changed things for.
//
// The only history this project had was the Fix Log in docs/ARCHITECTURE.md
// — 122 entries of "indexed the raw array while the caller retired into the
// normalized one". That is the right register for the people maintaining
// the engine and the wrong one for everybody else, so these are written
// fresh rather than generated from it. An entry earns its place by changing
// something a player would notice at the table; an entry nobody at the
// table would feel does not belong here however much work it took.
//
// Shaped like the tutorial content next door (lib/tutorial/content): a
// readonly array of plain objects with stable ids and `body: string[]`, so
// the same guard tests can walk it. That matters more than it looks —
// release notes are player-facing copy, and the rules that copy lives under
// are not relaxed because the page is called "updates". No published
// thresholds or rates, nothing that names deliberately hidden state, and
// the game master is MythOS rather than any description of the machinery.
// See lib/tutorial/content/__tests__/noPlayerFacingSpoilers.test.ts and
// __tests__/mythosVoice.test.ts, both of which cover this file.
//
// One entry is one change, tagged with the release it shipped in, rather
// than one entry per release holding a bundle. The homepage wants "the last
// few things that changed" regardless of how they were grouped, and on the
// day there is exactly one release that distinction is the difference
// between showing five things and showing one.

export interface ReleaseNote {
  /** Stable slug. Never reused, never renumbered — it may be linked to. */
  id: string
  /** The release this shipped in, e.g. '1.0'. */
  version: string
  /** ISO YYYY-MM-DD. The day it is shown under; ordering comes from array position. */
  date: string
  title: string
  /** One short line for the what's-new panel. Defaults to the first sentence of the body. */
  gist?: string
  body: string[]
}

/**
 * Newest first. Order here IS the order shown — deliberately not sorted by
 * date at render time, because two things that shipped the same day still
 * have a most-important one, and only a person can say which.
 *
 * A new entry goes at the very top. People are shown what sits above the last
 * one they saw, so anything slipped in lower down is never announced.
 */
export const RELEASE_NOTES: readonly ReleaseNote[] = [
  {
    id: 'live-again',
    version: '1.4',
    date: '2027-01-02',
    title: 'Pages keep up with the story by themselves',
    gist: 'The story, map, wiki and character pages update the moment something happens, and the bell and chat no longer go quiet.',
    body: [
      'The story page, the world map, the wiki and your character\'s page now change as soon as a scene is told. Some of them used to wait for you to reload.',
      'Closing chat or ending turn order no longer stops the bell or the chat from updating for the rest of your visit.',
    ],
  },
  {
    id: 'the-world-and-the-dice',
    version: '1.4',
    date: '2027-01-02',
    title: 'The map shows who is there, and the dice land on the table',
    gist: 'The world map shows people you know of, and you can ask to see the dice when a risky action is decided.',
    body: [
      'The map already showed who holds the land. It now also shows the people you know of, where you can see them, and where you last saw or heard of them. What has lately happened at a place is there when you rest on it or choose it.',
      'From the story page you can open that same map without leaving the scene.',
      'If you want to see the dice when a risky action is decided, turn that on in Settings. They show how the two landed and whether it was a miss, a partial success, or a full success. What helped or hindered stays in Behind the screen. If you prefer less motion, they appear already settled.',
    ],
  },
  {
    id: 'spent-is-spent',
    version: '1.4',
    date: '2027-01-02',
    title: 'What you use up comes off your sheet',
    gist: 'Throw it, drink it or hand it over, and your sheet keeps up with the story.',
    body: [
      'Sometimes the story had you throw or use something and your sheet still showed it. When you say you are doing something with a thing you carry, MythOS now checks what became of it.',
      'Something handed to another player\'s character turns up on their sheet.',
      'Setting a thing down within reach, or putting it away, does not lose it.',
    ],
  },
  {
    id: 'premades-come-ready',
    version: '1.4',
    date: '2027-01-02',
    title: 'Premade characters come ready',
    gist: 'Pick a premade character with a rank and the power behind it is chosen already. Tap to change it.',
    body: [
      'Where a rank is built on a power, a premade character who holds one now arrives with that power. If you would rather they had another, tap it. There is nothing to type.',
      'If your character already has a rank and no power, their page now asks which it is. Tap one and it is theirs.',
      'For a world that was already running, the admin has to press Update this world once.',
    ],
  },
  {
    id: 'write-your-character',
    version: '1.4',
    date: '2027-01-02',
    title: 'Write your character whenever you like',
    gist: 'Tap the words on your character sheet to change them: their past, how they look, what they want.',
    body: [
      'Their description, looks, personality, backstory, goals and pronouns can all be written from the character page. Tap one to change it. Anything left empty asks you for it.',
      'Your backstory is yours to rewrite until their first scene. After that the story has drawn on it, so you can add to it but not change what is there.',
      'MythOS takes what you write there as true.',
    ],
  },
  {
    id: 'notes-stay-yours',
    version: '1.4',
    date: '2027-01-02',
    title: 'Private notes and whispers stay with the people they belong to',
    gist: 'A private note stays yours, a host note stays with the host, and a whisper stays between the two of you.',
    body: [
      'A private note is only for the person who wrote it, including when notes are filtered or a campaign is exported. A note marked for the host is only for the host. A whisper is only for the person who sent it and the person it was sent to.',
      'Changing your password, or resetting it from email, signs out other devices. If you changed it while signed in, this browser stays signed in.',
    ],
  },
  {
    id: 'ranks-with-powers',
    version: '1.4',
    date: '2027-01-02',
    title: 'A rank comes with the power behind it',
    gist: 'Where a rank is built on a power, nobody starts at it or reaches it with none.',
    body: [
      'In some worlds a rank is built on the powers a person holds, and in others it is only a title. Where it is built on them, a character could still be given one with none to show for it.',
      'Now a new character there has to have at least one of those powers to start at a rank, and ranks gained in play need one too.',
      'If yours already has a rank and no power, the story will have somebody ask what you hold. Say what it is and it goes on your sheet.',
      'In a world that is already running, the admin has to press Update this world first.',
    ],
  },
  {
    id: 'wounds-that-count',
    version: '1.4',
    date: '2027-01-02',
    title: 'Injuries match what hit you, and your sheet explains them',
    gist: 'Going down can leave an injury where you were hit. It makes things harder until it mends, and your sheet says how.',
    body: [
      'A lasting injury used to be picked at random and did nothing. Now it is where the blow landed, and it makes what you try harder until it mends.',
      'The worst blows can cost you an eye, a hand, an arm or a leg.',
      'Many injuries mend with time. A lost limb does not, but if your world has a way to heal it or make up for it, that works.',
      'Your character sheet now says what each wound or condition does to you, what would end it, and what happens if your health runs out.',
    ],
  },
  {
    id: 'email-stays-yours',
    version: '1.4',
    date: '2027-01-02',
    title: 'Your email stays private',
    gist: 'Other players no longer see your email address. Pick a display name in Settings so they know who you are.',
    body: [
      'If you had not picked a display name, other players saw your email address instead. Now they see "A player", with your character\'s name beside it where that helps.',
      'You can pick a display name in Settings.',
      'To find a friend by email, type the whole address. Part of a name still works.',
    ],
  },
  {
    id: 'only-the-story',
    version: '1.4',
    date: '2027-01-02',
    title: 'Cleaner story lines on your campaign page',
    gist: 'The lines from your story on the campaign page no longer have stray dashes in them.',
    body: ['The campaign page opens with the last thing that happened. Rows of dashes could turn up in the middle of it. They are gone.'],
  },
  {
    id: 'named-not-numbered',
    version: '1.4',
    date: '2027-01-02',
    title: 'Your growth history reads properly',
    gist: 'Abilities you learn show by name in your growth history, and quest rewards add up with what you already carry.',
    body: [
      'An ability you had learned could show as an internal code on your character sheet. It now shows its name.',
      'Being rewarded with more of something you already carried could lose count of it. It adds up now.',
    ],
  },
  {
    id: 'one-refusal-once',
    version: '1.4',
    date: '2027-01-02',
    title: 'Settling a favor is felt once',
    gist: 'When a scene already showed how somebody took it, paying back or refusing a favor no longer moves them a second time.',
    body: [
      'Turn somebody down in a scene and they hold it against you once, not twice. The same goes for the good will you earn by paying them back.',
      'The world also keeps track of the enemies you make and lose along the way.',
    ],
  },
  {
    id: 'what-you-wrote-is-what-goes',
    version: '1.4',
    date: '2027-01-02',
    title: 'Submitting from the keyboard sends what you wrote',
    gist: 'Submitting without the button could send an older draft of your action. It no longer does.',
    body: [
      'If you submit your action from the command menu or with a shortcut, what goes is what is in the box at that moment, in the scene you are looking at.',
    ],
  },
  {
    id: 'what-ails-you',
    version: '1.4',
    date: '2027-01-02',
    title: 'What ails you, where you can see it',
    gist: 'Your card beside the story now names anything you are suffering from.',
    body: [
      'The card next to the story was meant to name whatever is wrong with your character, and never did. Now it does, right where you decide what to do next.',
    ],
  },
  {
    id: 'heal-the-patient',
    version: '1.4',
    date: '2027-01-02',
    title: 'Healing a friend heals the friend',
    gist: 'Something that heals now mends whoever you use it on, not whoever was carrying it.',
    body: [
      'Use something healing on another character, or on anybody else in the scene, and they are the one who mends.',
      'Giving it away, selling it or losing it no longer heals you.',
    ],
  },
  {
    id: 'both-of-them-count',
    version: '1.4',
    date: '2027-01-02',
    title: 'Two things happening to you at once both count',
    gist: 'When a turn told of you twice, only the last part was kept. Now all of it is.',
    body: [
      'If you were hurt by one thing and then learned or suffered another in the same turn, the first could be lost. Both are saved now.',
    ],
  },
  {
    id: 'not-while-you-are-away',
    version: '1.4',
    date: '2027-01-02',
    title: 'A scene you are not in cannot touch you',
    gist: 'Somebody else’s scene can no longer hurt your character, take their things or move them while they are elsewhere.',
    body: [
      'Harm, conditions, belongings, money and where you stand now change only in a scene you are in.',
      'Your name still travels. What people think of you, and what is owed to or by you, can change while you are away.',
    ],
  },
  {
    id: 'harm-that-fits',
    version: '1.4',
    date: '2027-01-02',
    title: 'How badly you are hurt follows from how it went',
    gist: 'A clean success no longer leaves you half dead, and losing a real fight always costs you something.',
    body: [
      'How the roll went, and how dangerous what you are up against is, now set how much harm can be done, to you and by you.',
      'MythOS still tells the wound, inside what the roll allows. When the two did not match, the list of what changed that turn says so.',
      'Falls, fires and other harm you did not roll for have a sensible limit too.',
    ],
  },
  {
    id: 'down-not-out',
    version: '1.4',
    date: '2027-01-02',
    title: 'Going down is no longer the end of the road',
    gist: 'If everybody is down, you can still send a thought, and the story picks you up from there.',
    body: [
      'Before, somebody playing alone who was knocked out could do nothing at all, and the scene waited for good.',
      'Now MythOS tells what becomes of you. Unless you are dying, you come round: hurt, maybe a prisoner, but able to act.',
      'With friends still standing, the scene goes on without waiting for whoever is down. Given time in the world, they come round by themselves too.',
    ],
  },
  {
    id: 'between-life-and-death',
    version: '1.4',
    date: '2027-01-02',
    title: 'Dying comes down to the dice, and to your friends',
    gist: 'Whether a dying character pulls through is rolled like everything else, and anybody trying to save them helps.',
    body: [
      'MythOS tells you how it went, but no longer decides it. The roll is listed with the others from that turn.',
      'Help in any form counts: a bandage, a prayer, dragging them out of the fire. The better it goes, the better their chances.',
      'Somebody who was pulled back and has healed a little can act again. Before, they could be left unable to.',
    ],
  },
  {
    id: 'a-proper-ending',
    version: '1.4',
    date: '2027-01-02',
    title: 'The last thing you do in a scene is always answered',
    gist: 'Ending a scene now waits for its last turn to be told, and the host can move on without somebody who is away.',
    body: [
      'If that last turn cannot be told, the scene stays open so you can try again. Before, it could close without an answer.',
      'The host could already choose to go on without waiting for everybody, but it did not work. Now it does.',
    ],
  },
  {
    id: 'once-and-only-once',
    version: '1.4',
    date: '2027-01-02',
    title: 'What happens to you happens once',
    gist: 'If a turn is interrupted partway, you no longer risk being hurt or paid twice, or having your luck change.',
    body: [
      'A turn that fails is now told again from a clean start, with the same rolls. One that was already told is finished off and not told differently.',
      'Anything you send while MythOS is still writing now counts toward the next turn. Before, it could go unanswered.',
    ],
  },
  {
    id: 'less-to-read-before-you-play',
    version: '1.4',
    date: '2027-01-02',
    title: 'Less to read before you play',
    gist: 'The story opens on the scene with the place to act right under it, and every screen on the way there is shorter.',
    body: [
      'On a phone, the story page used to open far down on the chat. It now opens on what just happened. Earlier parts of a long scene wait behind one line, and the chat, map and threads are folded together below.',
      'To start a campaign, pick a world and name it. Everything else has a good answer already, and is there under More choices if you want it. You are taken into the world as soon as it is ready.',
      'The introduction is one short card instead of five, and it waits until you open a story.',
      'If you have no character yet, the Characters and Story pages both lead you to making one.',
    ],
  },
  {
    id: 'something-in-your-pocket',
    version: '1.4',
    date: '2027-01-02',
    title: 'Ready-made characters start with some money',
    gist: 'A character you pick from a card now begins with money that suits who they are, instead of none at all.',
    body: [
      'The rich begin with more than a runaway does, and money from another world is no use in this one. Characters you already have are not changed.',
    ],
  },
  {
    id: 'what-to-do-next',
    version: '1.4',
    date: '2027-01-01',
    title: 'Your world opens with what to do next',
    gist: 'A campaign now opens by telling you whose move it is and how the story left off, with one button to get back in.',
    body: [
      'If it is your move, it says so. If somebody else has yet to act, it says who. If you have no character yet, it takes you to making one.',
      'On a phone, the news and numbers of the world are folded away under their titles. Tap one to open it.',
    ],
  },
  {
    id: 'no-more-stuck-zoom',
    version: '1.4',
    date: '2027-01-01',
    title: 'No more stuck zoom on iPhone',
    gist: 'Tapping a text box on a phone should no longer zoom the page in and leave the side cut off.',
    body: ['You can still pinch to zoom whenever you want to.'],
  },
  {
    id: 'new-faces-walk-in',
    version: '1.4',
    date: '2027-01-01',
    title: 'New characters to pick from arrive while you look',
    gist: 'When somebody takes a ready-made character, the one who takes their place now appears without closing the page.',
    body: [
      'A new one takes a few moments to come. If one is on the way, it says so, and joins the list when they are ready. What you have typed and picked stays as it was.',
    ],
  },
  {
    id: 'only-your-word-for-it',
    version: '1.4',
    date: '2027-01-01',
    title: 'You can lie about who you are',
    gist: 'What your character says about themselves is a claim: people may believe it, doubt it or check.',
    body: [
      'Say you come from a great family and it does not become true because you said it. Somebody may believe you, want proof, or write to the family.',
      'The backstory you write when you make a character is the truth of them, and the storyteller holds to it.',
      'If you are lying, say so in your action. A lie that is believed can be found out later.',
    ],
  },
  {
    id: 'told-once',
    version: '1.4',
    date: '2027-01-01',
    title: 'Every moment told once',
    gist: 'The storyteller no longer sums up a turn and then tells it again, and what two of you do reads as one moment.',
    body: [
      'A turn used to open with how it all came out, then go back and play the same thing through. Now it starts in the action and only goes forward.',
      'When several of you act at once, your actions lead into each other instead of being told side by side.',
      'Anything thrown, eaten or handed over along the way should now come off your sheet more often.',
    ],
  },
  {
    id: 'bring-them-back',
    version: '1.4',
    date: '2027-01-01',
    title: 'Deleted a character? Bring them back',
    gist: 'A deleted character can be brought back for 30 days, and you can see who deleted them.',
    body: [
      'Deleting used to be final. Now a deleted character waits under the campaign\'s list of characters for 30 days, and one press puts them back as they were, with what they carry, know and owe.',
      'It says who deleted them, and when. Only the player whose character it is and whoever runs the campaign can see it.',
    ],
  },
  {
    id: 'what-you-carry',
    version: '1.4',
    date: '2027-01-01',
    title: 'What you carry counts',
    gist: 'The storyteller now knows what you wield, wear, carry and can spend, and holds the story to it.',
    body: [
      'Reach for something you do not have and it will not be there. You can still act with what you do have, or with what is close by.',
      'A makeshift knife and a good sword now play differently in the telling, and nobody sells to somebody who cannot pay.',
      'When something is lost, taken, broken, given away or used up, it leaves your sheet more reliably.',
    ],
  },
  {
    id: 'every-world-its-own-words',
    version: '1.4',
    date: '2027-01-01',
    title: 'Every world keeps its own words',
    gist: 'Names for magic and power from one setting no longer turn up in others.',
    body: [
      'The storyteller learned from examples that leaned on one book series, so its words for magic could slip into worlds where they do not belong. Those examples are gone.',
      'New campaigns started from the High Fantasy template now call their magic Spellcraft.',
    ],
  },
  {
    id: 'one-of-each',
    version: '1.4',
    date: '2027-01-01',
    title: 'No two players get the same ready-made character',
    gist: 'Once somebody begins as a ready-made character, it is theirs, and a new one is written in its place.',
    body: [
      'Everyone in a campaign used to pick from the same few, so two players could end up with the same stats and gear under different names.',
      'Now a ready-made character goes to whoever picks it first. A new and different one appears for the next player a little later.',
    ],
  },
  {
    id: 'starts-that-fit',
    version: '1.4',
    date: '2027-01-01',
    title: 'Characters start where their story does',
    gist: 'Ready-made characters now begin at a rank and with abilities that fit who they are, in every world.',
    body: [
      'A hopeful, a trained student and a seasoned hunter no longer start level. Each ready-made character says what rank they begin at and what they can already do.',
      'Building a character in detail, you can now also choose to begin with no rank at all, wherever you come from.',
      'For a world you already have, the admin presses the update button on the campaign page.',
    ],
  },
  {
    id: 'outsiders-start-unranked',
    version: '1.4',
    date: '2027-01-01',
    title: 'Ranks have to be earned',
    gist: 'In worlds that have ranks, a new character who has not earned one now starts without.',
    body: [
      'This only matters in worlds that have ranks, whatever they call them. Somebody new to such a world used to begin on the lowest one, as if they had already earned it. Now they begin with none.',
      'You can still choose a rank when you build a character in detail.',
    ],
  },
  {
    id: 'readable-over-art',
    version: '1.4',
    date: '2027-01-01',
    title: 'Campaign cards are easier to read',
    gist: 'Titles and text over campaign art are now easy to read, in light and dark.',
    body: [
      'The text on campaign cards, and the banner above them, now has proper shading behind it, so it reads over bright pictures.',
      'If you use the Dark Reader extension, it now leaves MythOS alone. MythOS has its own dark look, which you can choose in Settings.',
    ],
  },
  {
    id: 'proper-entrances',
    version: '1.4',
    date: '2027-01-01',
    title: 'New characters get a proper entrance',
    gist: 'Join a story partway and your character is brought in properly. Everyone is where the scene opens.',
    body: [
      'If you join while a scene is running, or come back after time away, the story now brings your character in and says how they got there. Before, they could simply be standing there.',
      'When a scene brings together characters who were in different places, everyone is now there on the map from the start of the scene.',
      'If some of the party are in a scene of their own, a new scene no longer pulls them in or waits on them. They can join once theirs is over.',
    ],
  },
  {
    id: 'party-apart',
    version: '1.4',
    date: '2027-01-01',
    title: 'The story page knows your whole party again',
    gist: 'Follow a split party in separate scenes, pick who the next scene follows, and see who everyone is waiting on.',
    body: [
      'When your party is in different places, the story page says who is where and lets you follow each of them in a scene of their own. Parts of this were built before but never showed up.',
      'Between scenes you can choose who the next one follows.',
      'While a scene waits, it tells you by name who still has to act. Scenes running side by side are labelled by who is in them, and the date in the world shows beside the scene.',
      'You are only told where someone is if your character knows the place.',
    ],
  },
  {
    id: 'leave-campaign',
    version: '1.4',
    date: '2027-01-01',
    title: 'You can leave a campaign',
    gist: 'Leave a campaign from your campaign list. Your character stays in the world in case you return.',
    body: [
      'On your campaign list, a campaign with other people in it now has a way to leave. It asks you first.',
      'Your character stays in the world and the story says why they have gone. Come back with a new invite and they are yours again.',
      'If you are the only one running the campaign, you choose who takes over.',
      'Nobody waits on a player who has left. If everyone else has acted, the scene moves on.',
    ],
  },
  {
    id: 'saved-turns',
    version: '1.4',
    date: '2027-01-01',
    title: 'Your turn is kept when MythOS has to rest',
    gist: 'If MythOS cannot answer right away, your turn is saved and answered by itself later.',
    body: [
      'Now and then MythOS has to rest. When that happens the story page says so, your turn is saved, and it is answered by itself once MythOS is back. Before, it gave up after a few tries and you had to send it again.',
      'Starting or ending a scene while it rests tells you to try again later, and leaves your story exactly as it was.',
    ],
  },
  {
    id: 'played-it-ourselves',
    version: '1.4',
    date: '2027-01-01',
    title: 'We played a campaign and fixed what got in the way',
    gist: 'No more unanswered turns, right pronouns every time, and your character is always somewhere on the map.',
    body: [
      'Answer a scene the moment it appears and your turn now gets its reply. Before, one sent too quickly could sit there unanswered. Any still waiting are picked up when you open the scene.',
      'If MythOS gets stuck partway through a turn, it starts again by another route instead of leaving you waiting.',
      'MythOS only reads what you just did. It used to be handed everything you had done in the scene, and could mistake an old action for a new one.',
      'Your pronouns are used everywhere, quest log included. With none set, you are they.',
      'If you never said where your character starts, they are standing where their first scene opens. The map, the weather and what you did there all follow from that.',
      'Minor characters in a scene with you are now as well described to MythOS as important ones.',
      'Asking a plain question no longer says the dice are broken.',
    ],
  },
  {
    id: 'blocked-portraits',
    version: '1.4',
    date: '2027-01-01',
    title: 'Portraits that were refused for no good reason',
    gist: 'A joke in your pronouns or one rude word no longer costs you a portrait.',
    body: [
      'A single word could get a whole portrait refused, even a joke in the pronouns box. MythOS now tries again with plainer words.',
      'If it is still refused, the character page says so and tells you to change the description, rather than to keep trying.',
      'If yours never showed up, press Paint a portrait on your character page.',
    ],
  },
  {
    id: 'opening-quest',
    version: '1.4',
    date: '2027-01-01',
    title: 'A first quest that shows you around',
    gist: 'New worlds open with somebody asking you a small favor. Doing it teaches you how the world works.',
    body: [
      'Playing in a world you do not know? Your first scene now opens with somebody who lives there asking for your help.',
      'The job is small and close by, and it takes you past the things worth knowing: how power works there, who is in charge, what people are afraid of. Nobody stops to lecture you.',
      'It is a quest like any other. It is on your Quests page, whoever asked will pay you or owe you, and you can say no.',
      'Already know the world? Untick it when you create one. For a world nobody has played yet, whoever runs it can turn it off in Admin.',
    ],
  },
  {
    id: 'scenes-are-kept',
    version: '1.4',
    date: '2027-01-01',
    title: 'Your scenes are not forgotten',
    gist: 'What you did stays remembered however long you are away, and going back to a place brings back what happened there.',
    body: [
      'What happened in your scenes is now kept apart from the news of the wider world. Be gone for a month, and your last scene is still the freshest thing MythOS remembers about you.',
      'Go back to a place and what you did there comes back with you.',
      'People remember what they did with you as well as what they got up to without you.',
      'MythOS looks first for whatever bears on what you just did.',
      'Scenes that had already been folded away into summaries are coming back whole.',
      'Each turn of a scene also uses less of your balance than it did.',
    ],
  },
  {
    id: 'quests-from-the-world',
    version: '1.4',
    date: '2027-01-01',
    title: 'People ask for your help',
    gist: 'When a road closes, a town burns or a friend dies, somebody you know of may come asking for help.',
    body: [
      'When the world goes wrong for somebody you know of, they may ask you to do something about it: a road that has closed, a town in ruins, people fleeing, a war they did not start, a friend who died, stores that have run out.',
      'Your Quests page shows who is asking, what for, and what happened to make them ask. Open the reason to follow it back.',
      'What they offer is what they have. A faction pays out of its own stores. Somebody with nothing will owe you, and you can call that in later.',
      'Answer in a scene. Saying no costs you nothing. If the trouble ends without you, or you leave them waiting too long, they stop asking.',
      'Nobody asks a party they have cause to hate.',
    ],
  },
  {
    id: 'shorter-updates',
    version: '1.4',
    date: '2027-01-01',
    title: 'Catch up at a glance',
    gist: 'This panel: what changed while you were gone, once, in short.',
    body: [
      'When you open the game after something has changed, a short panel tells you what. You see it once, on whichever device you open first.',
      'The updates page is shorter too: one update a day. Open a day for its changes, and a change to read about it.',
    ],
  },
  {
    id: 'prices-follow-supply',
    version: '1.4',
    date: '2026-12-31',
    title: 'Shortages cost you',
    gist: 'Closed roads, fighting and empty stores now make things scarce, and scarce things cost more.',
    body: [
      'What a place is short of now comes from what is happening to it: the roads its goods come in by, the damage it has taken, fighting, the weather, and how the stores of whoever holds it are doing.',
      'Shortages reach your purse. If the mine town is under siege, iron costs more at the end of its road, and the smith will tell you why. When things get bad enough there is none to buy at any ordinary stall, and you will have to find another way. What you carry of it is worth more too.',
      'A thriving town with its roads open is a good place to shop.',
      'Places in the World section say what they are short of and why, as far as your character has heard. News travels when a road closes or opens again.',
    ],
  },
  {
    id: 'downtime-on-the-world-clock',
    version: '1.4',
    date: '2026-12-31',
    title: 'Downtime happens in the world',
    body: [
      'What your character does between scenes now runs on the same calendar as everything else. A week of work takes a week of the world, whether that passes in scenes or while nobody is playing. Anything already under way carries on from where it was.',
      'What is going on around you gets into it. A battle, a storm, a harsh law or a town in ruins makes the work harder and slower. A thriving town makes it easier. What came of it follows from how the days went and what you answered.',
      'The page reads like a diary now: say what you are doing in your own words, and answer when somebody needs an answer. The buttons for skipping days are gone.',
      'Secrets you dig up this way are kept in your Secrets section, as something you know or as a clue. If you find out something that was already being hidden, it is the same secret.',
      'If something cannot be done here and now, you are told why. You can also give up one thing for another.',
      'In scenes, the storyteller knows what you have been busy with.',
    ],
  },
  {
    id: 'deaths-far-away',
    version: '1.4',
    date: '2026-12-31',
    title: 'People can die while you are elsewhere',
    body: [
      'Battles, struggles over who leads, the fall of a faction and the ruin of a town can now cost somebody you know their life. It is rare, and there is always a reason you can trace.',
      'You hear of it when word reaches your character, not before. Until then the story carries on as if they were alive, because as far as you know they are.',
      'It matters who they were. Somebody takes their place, their friends remember whose army it was, promises to them end or can no longer be kept, and an errand they gave you passes to whoever wants it done.',
      'Nobody in the scene you are playing, near you, or in your last few scenes dies this way.',
    ],
  },
  {
    id: 'favors-come-due',
    version: '1.4',
    date: '2026-12-31',
    title: 'Favors come due',
    body: [
      'People and factions now collect what you owe them, when they need it: a war, a home falling apart, an empty purse, a rival. You will be told who is asking and what for, and your character page says so too.',
      'Answer them in a scene. Repay it, refuse it, or talk them into something else or more time. Coming through earns their trust. Refusing, or never answering, costs it, along with your name with their people.',
      'The same goes for a call to arms you have not served. The recruiters lose patience.',
      'Nothing is held against you while you are away. Only scenes you play count as time to answer.',
    ],
  },
  {
    id: 'words-given',
    version: '1.4',
    date: '2026-12-31',
    title: 'Words given, kept and broken',
    body: [
      'Factions now swear things to each other: a truce, to come to each other’s defense, or to protect a weaker neighbor. When one is attacked, whoever swore to defend it is called on. Some come. Some do not.',
      'A broken oath makes enemies. Leaders who hear of it stop trusting the one who broke it, and will not swear anything to them for a long time.',
      'If you lead a faction, you can offer a pact, answer one or renounce one, in a scene or by letter. Your faction page says what is sworn. If you are called on and do nothing, your word is broken.',
      'People keep track of what they promise you, too. Whether they come through depends on who they are and what they think of you. If they let you down, you will hear, and they owe you for it. Promises made to you are listed on your character page with your own.',
    ],
  },
  {
    id: 'laws-you-can-feel',
    version: '1.4',
    date: '2026-12-31',
    title: 'Laws you can feel',
    gist: 'Curfews, dues, closed borders and calls to arms now shape the place you are in, and breaking them costs you.',
    body: [
      'The law where you are standing now shows. Under martial law there are patrols and a curfew. Under heavy dues there are collectors at the gate. Behind closed borders, strangers get questions.',
      'You can break the law, but it is harder with its keepers about, and being caught costs you with whoever made it. Leaders and people they trust are let past.',
      'A call to arms can call you. If you are on that ground when the recruiters come, you owe service until you serve, get out of it, or the law ends. You will be told.',
      'Border laws reach the neighbors. Closing a border costs everybody who traded across it, and can hold up goods that have no other way home. Opening one makes the neighbors richer too.',
    ],
  },
  {
    id: 'secrets-used',
    version: '1.4',
    date: '2026-12-31',
    title: 'Secrets can be used against people',
    gist: 'Somebody who knows a damaging secret can now use it against its owner, and so can you.',
    body: [
      'Somebody who knows a damaging secret no longer only keeps it or spreads it. They can hold it over whoever it would hurt, for money, a law, their seat, peace, or another secret.',
      'You can do it too, in a scene. And somebody can do it to you: you will hear what they want, and you answer in a scene. Saying nothing counts as a no.',
      'Giving in costs you, and they may be back. Refusing dares them to tell. Either way, nobody forgets it.',
      'It stays between the two of you. Everybody else only sees what comes of it.',
    ],
  },
  {
    id: 'word-gets-around',
    version: '1.4',
    date: '2026-12-31',
    title: 'What leaders hear shapes everything',
    gist: 'Leaders now act on what they have heard, true or not, in more than just war.',
    body: [
      'Leaders already went to war on what they had heard. Now they do everything else on it too, true or not.',
      'Spread word that somebody is falling apart and their allies may drop them, refuse to lend to them, or turn on them. Spread word that they are thriving and an enemy may leave them alone, or a stranger may make friends.',
      'You can trace a broken alliance or a refused loan back to the rumor behind it, if your character knows of both.',
    ],
  },
  {
    id: 'letters-home',
    version: '1.4',
    date: '2026-12-31',
    title: 'Write to the faction you lead',
    gist: 'Lead a faction from afar: write to your people, and wait for the letter to arrive.',
    body: [
      'Away from your people? Write them a letter on your faction\'s page, in your own words. Lay down a law, answer somebody, move the army, or just ask how things are.',
      'It takes as long as the road does. Somebody opens it, does what they can, and writes back as themselves, so a loyal steward and a resentful captain will not answer alike.',
      'Orders given in a scene still happen at once, and stand over anything a letter on the road says. You can also call a letter back in a scene.',
    ],
  },
  {
    id: 'war-is-yours',
    version: '1.4',
    date: '2026-12-31',
    title: 'Lead your faction in war',
    body: [
      'If your character leads a faction, it no longer starts or joins wars without you. You declare war in a scene, over a place or on a rival, in your own words.',
      'Send your army where you want it: hold a crossing, sit on their trade, guard home. While it is away the war goes on without its full strength.',
      'Offer peace, answer an offer, or leave a war you joined for a friend. A losing enemy may come to you first. Your fighters and your ordinary people will feel differently about all of it.',
      'You are told when somebody declares war on you or offers terms.',
      'The page for your faction has lost its buttons. It now tells you how things stand, and everything a leader decides, from laws to peace, is decided in a scene.',
      'Fixed: MythOS could forget you led a faction if it was a quiet one, and miss your orders. If an order cannot be carried out, you now hear why.',
    ],
  },
  {
    id: 'truer-worlds',
    version: '1.4',
    date: '2026-12-31',
    title: 'Known worlds look more like themselves',
    body: [
      'Worlds with a map of their own are drawn much closer to it, with islands, seas and countries where they belong.',
      'Abilities now begin with the power a world is best known for, its kinds and its stages, before single techniques. New worlds get this even without a wiki.',
      'For a map you already have, an admin can press "Redraw the map" to have it laid out again.',
    ],
  },
  {
    id: 'world-by-name',
    version: '1.4',
    date: '2026-12-31',
    title: 'Your world goes by its own name',
    body: [
      'When a character knows more than one world, the map now calls the story\'s own by its real name instead of "The world of this story".',
      'For a world made before today, press "Update this world" once to fill the name in. If it comes out wrong, an admin can rename it on the map.',
    ],
  },
  {
    id: 'ground-and-battle',
    version: '1.4',
    date: '2026-12-31',
    title: 'The ground matters, and armies meet on it',
    gist: 'Mountains, swamp and snow slow armies down, and armies that meet on the road now fight.',
    body: [
      'Mountains, swamp and snow are slow to cross. Journeys, marches, news and trade all take longer over rough ground, and bad weather closes the high and wild roads first.',
      'Whoever holds a hill fort or a mountain pass is harder to drive out of it.',
      'Enemy armies that run into each other now fight there and then. Both lose people, the beaten fall back, and the war swings. Battles are told in the Chronicle and marked on the map for anybody who has heard of them.',
      'An army stopped on somebody else\'s land lives off it, and the place suffers for it. An enemy army camped on a trade route cuts it.',
    ],
  },
  {
    id: 'where-they-are-from',
    version: '1.4',
    date: '2026-12-31',
    title: 'Where they are from decides the map they start with',
    body: [
      'A local now starts out knowing the country around their home well, and the rest of the world\'s towns by name. A newcomer knows the towns by name. An outsider knows nothing of this world at all.',
      'An outsider has their own world instead. Somebody from Earth starts with a map of Earth, which you can switch to in the Maps tab. Nobody born here knows any of it until it is spoken of in a scene.',
      'There is a new question when you make a character: where are they from?',
      'People keeping company still tell each other about places, now a few at a time instead of all at once.',
      'Characters already playing keep the map they have. To give an outsider among them their own world, an admin can press "Update this world".',
    ],
  },
  {
    id: 'your-own-map',
    version: '1.4',
    date: '2026-12-31',
    title: 'Bring your own map',
    body: [
      'An admin can now use a map picture of their own, from a book, a wiki or their own hand. It is at the bottom of the Maps tab.',
      'Places named on the picture are put where it has them. The rest go on by estimate, and any place can be moved. Roads, and how long journeys take, follow from where things are.',
      'Players see only the parts of the picture their own characters know. The rest is covered, names and all.',
      'When the story reaches somewhere new that the picture names, it goes where the picture has it.',
    ],
  },
  {
    id: 'your-worlds-own-attributes',
    version: '1.4',
    date: '2026-12-31',
    title: 'Attributes and abilities from your world',
    body: [
      'Character sheets now use the attributes your world really has. If its wiki lists four, your character has those four, by those names. Generic names no longer show up anywhere.',
      'Abilities come from the wiki too. Plain fantasy ones that older worlds were given are replaced by ones that belong there, and whatever your character has learned carries over.',
      'A world with no wiki gets attributes and abilities written for its setting.',
      'For a world you already have, the admin presses the update button on the campaign page.',
      'The stray scrollbars and the white square on rows of tabs are gone.',
    ],
  },
  {
    id: 'a-map-of-your-own',
    version: '1.4',
    date: '2026-12-31',
    title: 'Your map is what your character knows',
    body: [
      'Each player now sees the world as their own character knows it. You know a place by going there, by being told of it, or because everybody has heard of it.',
      'What the map says about a place is how it was when you last saw it or had word. A town may fall and you will not know until you go back or the news reaches you. The same goes for armies and wars.',
      'Characters in the same place tell each other what they know, and MythOS knows who has never heard of somewhere.',
      'You keep every place you could already see. Admins who also play see their own character\'s map, with a switch below it to show everything.',
    ],
  },
  {
    id: 'the-story-sees-the-world',
    version: '1.4',
    date: '2026-12-31',
    title: 'The story sees the world as it is',
    body: [
      'MythOS now knows what state every place you have found is in when it tells your story. A town in ruins looks ruined, streets people have fled are empty, and where trade is cut off there is less to buy and it costs more.',
      'It also knows the map: what country a place lies in, and how long the road there is.',
      'Your own journeys now take as long as the road does, the same as they do for armies and news. The date moves on by at least the time the road takes, unless you have a quicker way there.',
    ],
  },
  {
    id: 'update-this-world',
    version: '1.4',
    date: '2026-12-31',
    title: 'One button to bring an older world up to date',
    body: [
      'If your world was made before some of what the game can do now, its admin sees an update on the campaign page. One press does all of it: goes back to the wiki for its most important pages, fills in missing places and people, draws the map, and adds origin cards, voices, a banner and portraits.',
      'It only adds. Your story, characters and factions stay as they are, though places may move on the map.',
      'You can close the page while it works, and it tells you when it is done. If a part does not work it says which and why, and lets you try just that part again when that could help.',
      'It is also at the top of the campaign settings.',
    ],
  },
  {
    id: 'true-geography',
    version: '1.4',
    date: '2026-12-31',
    title: 'Maps that follow the world',
    body: [
      'The world map is now laid out from the world\'s own geography. If you built your world from a wiki, places go where the wiki says they are, using its own interactive map when it has one, and the important places it describes are added.',
      'It is drawn like an old inked map now: parchment, coastlines, mountains, forests, named seas, and castles, towns and ruins sketched where they stand. Factions show as a wash of color along their borders.',
      'Search for a place or region, or narrow the map to one sort, such as strongholds or ruins. Choosing a place tells you what it is as well as who holds it.',
      'Roads follow the ground, so a journey is as long as it looks. Places you discover in play appear near where you were.',
      'For a world you already have, an admin can press Redraw the map at the bottom of the Map tab.',
    ],
  },
  {
    id: 'essentials-first',
    version: '1.4',
    date: '2026-12-31',
    title: 'Wiki imports start with what matters',
    body: [
      'Importing a wiki now brings in the pages a world stands on first: its main places, powers, rules, history and people. Everything else follows.',
      'It works out which those are from how the wiki files its pages, what its front page points to and what the rest of the wiki links to most.',
      'New worlds are built from those pages, so they are ready to play sooner and stay closer to the source.',
    ],
  },
  {
    id: 'living-map',
    version: '1.4',
    date: '2026-12-31',
    title: 'A living map of the world',
    body: [
      'The Map tab now opens on the whole world: who holds which land, where the borders run, what is being fought over, and where your characters are.',
      'Armies are real. When factions go to war their armies set out by road, take time to arrive, and fight better once they are there. You can watch them on the way.',
      'Trade routes are drawn too, and you can see when fighting or weather has cut one off.',
      'Choose a place to see who holds it, which armies are there or on their way, who it trades with and where its roads lead. You can zoom, drag, and turn each layer off, or read the whole thing as a list.',
      'You only see places and factions you have found. Scene maps are still there, underneath.',
    ],
  },
  {
    id: 'rule-a-faction',
    version: '1.4',
    date: '2026-12-31',
    title: 'Lead a faction, and answer to it',
    body: [
      'If your character leads a faction, your character page now has a section for running it. Bring in laws or end them, set its direction, and see how loyal each of your people is.',
      'Laws do real things. They fill or drain the stores, steady people or wear on them, raise fighters, and change who comes to live with you. Every one pleases some of your people and angers others.',
      'Your people push back. They ask you for laws, and take it badly when you refuse or never answer. Somebody disloyal and ambitious enough will try to take your place, and can win.',
      'Factions led by others work the same way, so their laws change and their leaders fall while you are busy elsewhere. A faction\'s laws are listed with it in the World section.',
      'You can also take over a faction, give one up, or change its laws in the middle of a scene.',
    ],
  },
  {
    id: 'npc-voices',
    version: '1.4',
    date: '2026-12-31',
    title: 'Everybody sounds like themselves',
    body: [
      'Each person you meet now has a way of speaking that is saved with them, so they sound the same every time and unlike anybody else.',
      'New worlds come with voices. In worlds you already play, people find theirs over the next few scenes, starting with whoever you are talking to.',
      'Campaign admins can read and rewrite a voice on the NPCs tab.',
    ],
  },
  {
    id: 'people-lie-now',
    version: '1.4',
    date: '2026-12-31',
    title: 'People lie, and can be caught',
    body: [
      'People in the world now lie on purpose: to hide something, to look stronger than they are, to turn others on a rival, or to blacken your name.',
      'Others believe them and act on it, up to going to war. You are never told somebody is lying. Check the story and you can catch them.',
      'Lies you catch are listed under Secrets on your character page. A liar who is shown up loses trust with everybody they fooled, and people they turned against you come back round.',
    ],
  },
  {
    id: 'promises-link-back',
    version: '1.4',
    date: '2026-12-31',
    title: 'Promises link back to what happened',
    body: [
      'Open any piece of news under a promise to see how it came about. The same goes for how a promise ended.',
      'New promises also link to the scene you made them in, and the scene they ended in.',
    ],
  },
  {
    id: 'secrets-kept-and-spilled',
    version: '1.4',
    date: '2026-12-31',
    title: 'Secrets, and who knows them',
    body: [
      'People in the world now hide things, and the world tracks exactly who is in on each one. Some are shared by only two people. Some are about who somebody really is.',
      'Your character page has a new Secrets section: what you have found out, and what you only suspect.',
      'You can add a secret of your own, a hidden identity included. Only you and the campaign\'s admins can see it, along with who you have told.',
      'Secrets get out. People confide in friends, rivals talk, and what comes out can shake a faction or cost you somebody\'s trust.',
    ],
  },
  {
    id: 'promises-meet-the-world',
    version: '1.4',
    date: '2026-12-31',
    title: 'Promises keep up with the world',
    body: [
      'When something happens that bears on a promise you made, you now see it on your sheet under that promise once the news reaches you. A place falls, a faction collapses, somebody changes sides, or someone else gets there first.',
      'News can settle a promise too, even while you are away. If it can no longer be kept, it ends as "could not be kept" rather than broken, unless you caused it or were already late.',
      'Whoever you made it to learns of it in their own time. You can get there first and tell them yourself.',
    ],
  },
  {
    id: 'promises-that-matter',
    version: '1.4',
    date: '2026-12-31',
    title: 'Your word now costs something',
    gist: 'Promises are now made to somebody, and keeping or breaking one changes how they see you.',
    body: [
      'A promise your character makes is now made to somebody. Their sheet shows who it was given to, when it is due on this world\'s calendar, and how the old ones ended.',
      'Keep it and that person trusts you more. Break it and they hold it against you, and so may the people they answer to. An oath weighs more than something said in passing.',
      'Let a deadline slide and the storyteller will bring it to your door. Being away from the game never breaks a promise by itself.',
      'Promises you had already made were carried over. Enemies you made along the way were missing from the sheet, and they are back where you can see them.',
    ],
  },
  {
    id: 'trace-what-happened',
    version: '1.4',
    date: '2026-12-31',
    title: 'Trace how things came to pass',
    body: [
      'Everything the world does on its own is now linked to what caused it. Open any line in the Chronicle to see what led to it and what came of it, so you can follow a war back to the grievance that started it.',
      'It only tells you what your party could know. Where the trail runs into something still hidden, it simply stops.',
      'The storyteller knows how each war began too, and tells it the same way.',
      'Older events were not linked when they happened, so the trail starts from here.',
    ],
  },
  {
    id: 'notifications-in-bulk',
    version: '1.4',
    date: '2026-12-31',
    title: 'A better notifications panel',
    body: [
      'Notifications are now one list, newest first, grouped by day. Switch between Inbox, Unread and Archived, or show only one kind, such as world news or messages.',
      'Select one, several or all of them, then mark them read or unread, archive them, or delete them. Archived ones are kept until you delete them.',
      'The page behind the panel no longer goes black, and world news shows which campaign it came from and the full text.',
      'The bell shows everything unread across your campaigns, and stays right on every device you have open.',
    ],
  },
  {
    id: 'the-clock-runs',
    version: '1.4',
    date: '2026-12-31',
    title: 'The world clock runs',
    body: [
      'Time in your world used to jump forward once a day and stand still in between, so the clock on the Overview page showed the same hour every time you looked. It now runs minute by minute, at the speed set for your campaign, and the date and time of day follow it.',
      'A new scene opens at the hour the clock shows.',
      'The daily pass over every world also has more room to finish, so quieter worlds no longer fall behind.',
    ],
  },
  {
    id: 'people-remember',
    version: '1.4',
    date: '2026-12-31',
    title: 'People remember what you did to them',
    body: [
      'Everyone you meet can now hold a grudge or a debt of gratitude, and remember what it was for. That includes the aide at the door, not only the lord behind it.',
      'People also change employers. Someone you insulted may end up working for the very house you need a favor from, and they will talk. The people in charge will treat you accordingly.',
      'It works for kindness as well. Someone you helped once may be the one who vouches for you.',
    ],
  },
  {
    id: 'news-from-offstage',
    version: '1.4',
    date: '2026-12-31',
    title: 'News from offstage no longer goes missing',
    body: [
      'When a world had a lot going on, the account of what happened away from your party could be lost overnight. The world still moved, but nobody told you about it.',
      'Those accounts now arrive whole.',
    ],
  },
  {
    id: 'the-world-takes-sides',
    version: '1.4',
    date: '2026-12-31',
    title: 'The world takes sides, and so do you',
    gist: 'Helping one faction now costs you something with its enemies.',
    body: [
      'Helping one faction used to change nothing with its enemies. Now, once it is plain whose side you are on, word gets around: their allies warm to you and their rivals cool. Make a real enemy and the people who hate them start to look at you differently too.',
      'Quests notice the world as well. If the person who asked for a job dies, someone in their faction may take it over. If nobody is left who can, the reward they promised goes with them, and it is up to you whether the job is still worth doing.',
      'And a quest about a war will tell you when that war is over.',
    ],
  },
  {
    id: 'towns-recover',
    version: '1.4',
    date: '2026-12-31',
    title: 'Towns can come back',
    gist: 'A town wrecked by war can now be rebuilt.',
    body: [
      'A town wrecked by war is no longer finished. Whoever holds it will pay to rebuild it once the fighting stops, as long as they are in decent shape themselves.',
      'When it is fit to live in again, the people who fled start coming home, and that includes the ones you know by name.',
      'So who holds a town after a war matters. A broke or crumbling faction will leave it to mend by itself, and that takes much longer.',
    ],
  },
  {
    id: 'rumors-and-grudges',
    version: '1.4',
    date: '2026-12-31',
    title: 'Rumors start wars, and grudges outlive them',
    gist: 'Rumors can start wars now, and the grudges outlive them.',
    body: [
      'Leaders now act on what they have heard, whether or not it is true. If word reaches one that a rival is falling apart, that may be all the encouragement they need. You can be the one who starts the talk.',
      'Friendships and grudges between people have a life of their own too. Two leaders who once fought will not rush into an alliance because it suits their factions this week, and two who are friends will put up with more from each other.',
      'Kill somebody, and the people who cared about them will remember who did it.',
    ],
  },
  {
    id: 'the-story-stops-where-you-would-answer',
    version: '1.4',
    date: '2026-12-31',
    title: 'The story stops where you would answer',
    body: [
      'You would swing a sword once and read about the whole fight: the parry, the riposte, the surrender, all of it decided without you. MythOS was playing your scenes out for you.',
      'It now takes the one thing you did, shows what comes of it right away, and stops at the point where you would want to answer. If somebody is about to grab you, disarm you or drag you off, you see it coming and get to do something about it.',
      'Replies are shorter for the same reason. And stairs no longer groan with resentment: things and places have stopped having feelings.',
    ],
  },
  {
    id: 'choose-how-your-world-plays',
    version: '1.4',
    date: '2026-12-31',
    title: 'Choose how your world plays',
    body: [
      'A horror story and a swashbuckling one used to play by the same rules. When you make a campaign you can now pick a style for it, or let your premise decide.',
      'Balanced is how it has always worked, and every existing campaign keeps it. Grim makes a clean success harder to come by, and a fight that goes badly goes very badly. Heroic leans your way. Intrigue gives you favors to call in and secrets to expose, and makes sure violence always costs you something.',
      'Whoever runs the campaign can change it later in its settings.',
    ],
  },
  {
    id: 'your-world-at-a-glance',
    version: '1.4',
    date: '2026-12-31',
    title: 'Your world at a glance',
    body: [
      'The front page of a campaign has been rebuilt. It opens on your world, with the way back into your story right there, and then tells you what is going on today: the season and the hour, the weather, what the leading power is up to, how the wars are going, the latest rumor, and whatever is closest to breaking.',
      'The rest of MythOS has a new coat of paint to match.',
    ],
  },
  {
    id: 'faces-for-the-people-you-meet',
    version: '1.4',
    date: '2026-12-31',
    title: 'Faces for the people you meet',
    body: [
      'New characters get a painted portrait, based on how you described them. If it is not how you pictured them, you can have it painted again once a day.',
      'The people who give you your quests get one too, once you have met them. Characters made before this can be painted from their sheet.',
    ],
  },
  {
    id: 'time-passes-while-you-are-away',
    version: '1.4',
    date: '2026-12-31',
    title: 'Time passes while you are away',
    body: [
      'Your world kept moving when you were gone, but its calendar did not. Wars could be fought and lost on a single afternoon. The date now moves along with everything else.',
      'Whoever runs the campaign can set how fast time goes by between scenes, from nearly still to about a month a day, so a season can turn while you are still around to see it.',
      'Rumors repeat themselves far less, too. The same weather is no longer the same headline every time.',
    ],
  },
  {
    id: 'bring-in-a-whole-wiki',
    version: '1.4',
    date: '2026-12-31',
    title: 'Bring in a whole wiki',
    body: [
      'Building a world on a big wiki used to pick up only a slice of it, and mostly the start of the alphabet. MythOS now looks across the whole thing and brings in far more, working through it in the background.',
      'You can choose which categories to bring in and which to leave out. Import the same wiki again later and only the pages you do not already have are added.',
    ],
  },
  {
    id: 'paying-is-clearer',
    version: '1.4',
    date: '2026-12-31',
    title: 'Paying is clearer',
    body: [
      'You now pay for each turn as it finishes, rather than for a whole scene at the end, and the markup on what a turn costs to run has been halved. If you cannot cover a turn, you are told before you take it.',
      'You can add $5, $15 or $30. Run out in the middle of a story and paying brings you straight back to it.',
    ],
  },
  {
    id: 'what-your-character-knows',
    version: '1.3',
    date: '2026-10-26',
    title: 'What your character knows',
    body: [
      'The world has always kept track of who was standing where when something happened, and of how word travels afterwards — by how near you were to it, and by who you know. None of that ever reached you. Your character knew things and you had no way to ask what.',
      'Your sheet now has it. Two lists: what you were there for, and what reached you later. The first is what you saw with your own eyes. The second is what somebody told you, which is a different kind of knowing — it arrives late, it arrives through people, and some of it is wrong.',
      'When a story does not quite add up, you will be told that much and no more. You will not be told which way it has been bent, because your character cannot tell either. That is the point of hearing things secondhand.',
      'What you know is yours. Nobody else at the table can read your lists, and you cannot read theirs — so what the party collectively knows is something you have to work out by talking to each other, the way it would be.',
    ],
  },
  {
    id: 'the-world-does-not-pause-for-your-scene',
    version: '1.3',
    date: '2026-10-26',
    title: 'The world does not pause for your scene',
    body: [
      'Sit in a scene for a while and the world takes a turn of its own around you. It always did. Nothing said so until you got up and left, and then a letter told you about it.',
      'There is now a short note in the margin of your scene: what moved out there since you sat down. A few lines, drawn from different corners of the world rather than from whichever corner happens to be noisiest, and nothing at all when nothing happened.',
      'It resets when a new scene begins, so it is always answering the same question — what has changed while I have been here — rather than quietly accumulating.',
    ],
  },
  {
    id: 'a-chronicle-of-the-world-itself',
    version: '1.3',
    date: '2026-10-26',
    title: 'A chronicle of the world itself',
    body: [
      'Your story log holds what you did. There was nowhere to read what the world did — the wars that started while you were elsewhere, the places that emptied, the powers that lost their footing. The letter waiting for you after a long absence covered some of it, briefly, and then it was gone.',
      'The whole record is now readable, newest first, as far back as it goes. It is grouped by the world\u2019s own turns, because eight things happening at once is different from eight things happening one after another, and a flat list loses that.',
      'The letter you get after an absence has also stopped skipping places. Weather, ruin, crowds and quiet were being recorded and left out of it; they are in it now.',
    ],
  },
  {
    id: 'who-owes-whom-and-what-cannot-get-through',
    version: '1.3',
    date: '2026-10-26',
    title: 'Who owes whom, and what cannot get through',
    body: [
      'Powers borrow from each other and fall behind on it. Roads carry goods until somebody closes them. People leave a place and go somewhere specific. All of this has been happening every turn and none of it was anywhere you could look.',
      'The World pages now show it. A power\u2019s page says who it owes and who owes it, in plain terms rather than figures. A place\u2019s page says what still reaches it, what has been cut, and where its people have been going — and says plainly when nothing can get through at all, which is the sort of thing worth knowing before you ride there.',
      'A person\u2019s page says who they count as a friend and who they count as a rival, which is also how word gets to them.',
      'Only what you have actually found is named. A power\u2019s debt to somebody you have never heard of is not listed as a debt to somebody you have never heard of; it is simply not there yet.',
    ],
  },
  {
    id: 'worlds-you-can-hand-to-someone-else',
    version: '1.2',
    date: '2026-10-01',
    title: 'Worlds you can hand to someone else',
    body: [
      'Until now every world started from nothing, alone. The only settings on offer were the handful that shipped with MythOS, and anything you built was yours and nobody else\'s — there was no way to let a friend, or a stranger, start from it.',
      'You can now publish a world you have made. It appears in a public list anyone can browse without an account, and anyone who likes the look of it can take their own copy in a single step: the same powers, the same factions, the same calendar, the same situation at the opening. Their copy is theirs. Nothing they do in it reaches your game, and nothing you do afterwards reaches theirs.',
      'What gets shared is the setting, never your table. Your scenes, your characters, what anyone said, what anyone rolled, your private notes: none of it is published, and none of it is in the copy somebody else takes. If you want people to read your actual story, that is what the chronicle link has always been for — and a chronicle now offers its readers a way into the world it describes, instead of ending on a full stop.',
      'Publishing is yours to undo. Taking a world back off the list leaves it working for anyone who already has the link or has already started from it, and you can put it back any time.',
    ],
  },
  {
    id: 'building-a-world-says-what-it-is-doing',
    version: '1.2',
    date: '2026-10-01',
    title: 'Making a world tells you what it is doing',
    body: [
      'Starting a campaign used to sit on "Building your world…" for a long, silent minute while a great deal happened that you could not see. If your connection dropped, or you closed the tab, or it simply took too long, the whole thing was lost and you began again from the form.',
      'It now works in the background and says which part it is on — drawing the map and deciding who holds it, settling the calendar and the customs, putting everyone where they belong. If it takes longer than it should, it carries on without you and the world turns up in your campaigns when it is ready rather than vanishing.',
      'Starting from a world somebody else published skips all of this. That work was already done once, by them, so your copy arrives more or less immediately.',
    ],
  },
  {
    id: 'invite-the-people-you-already-know',
    version: '1.2',
    date: '2026-10-01',
    title: 'Invite the people you already know',
    body: [
      'MythOS knew who your friends were and could do nothing with it. Inviting someone to a campaign meant making a link and then finding somewhere else — a chat, a message, an email — to send it to them.',
      'You can now invite a friend from inside the campaign, and they get the invitation here. It is addressed to them and only works for them, which is why it is safe to deliver this way where a copyable link would not be.',
      'Inviting the same person twice sends the nudge again rather than leaving two live invitations lying around, and someone you have barred from a campaign stays barred — an invitation is not a way back in.',
    ],
  },
  {
    id: 'a-letter-when-you-have-been-away',
    version: '1.2',
    date: '2026-10-01',
    title: 'A letter when you have been away a while',
    body: [
      'Your worlds have always kept turning while you were gone, and MythOS has always been able to tell you what happened when you came back. It just never went and told you there was anything to come back to.',
      'If you have been away from a campaign for a good while and something real has happened in it, you will get one letter saying what. Not a reminder that the app exists — the actual events, the same ones the lobby would show you on your return, and only the ones your character could have heard about.',
      'It will not write to you if nothing happened, it will not write often, and it stops writing if you do not come back. You can turn it off entirely under notification settings, and you can do that before ever receiving one.',
    ],
  },
  {
    id: 'a-world-that-argues-with-itself',
    version: '1.1',
    date: '2026-09-29',
    title: 'The world argues with itself now',
    body: [
      'A faction used to decide what to do next by looking mostly at itself — what it wanted, what it could afford. It now looks at the state of the world it lives in, and the world pushes back.',
      'Weather, ruin, hunger, a road someone cut, a rumour that reached the wrong ears, a debt that came due at a bad moment: all of it reaches the people who make decisions. The practical difference is that consequences travel. Something you did in one corner of the map shows up later in a choice someone makes on the other side of it, and it will not always be obvious that the two were connected.',
    ],
  },
  {
    id: 'war-costs-something',
    version: '1.1',
    date: '2026-09-29',
    title: 'A war costs something to fight',
    body: [
      'Armies used to grind against each other in a vacuum. Now the ground and the season take their share: fighting through winter wears both sides down, a battlefield already wrecked wears them down faster, and an attacker whose supply line does not actually reach the front pays for that every turn it continues.',
      'None of this is announced. You will read about a campaign stalling, or a siege that should have held collapsing early, and the reason will be somewhere in the state of the world rather than in a number anyone showed you.',
    ],
  },
  {
    id: 'nobody-starts-a-war-lightly',
    version: '1.1',
    date: '2026-09-29',
    title: 'Nobody starts a war lightly',
    body: [
      'Declarations are much harder to come by, because the people making them now have reasons not to. A faction already frightened of something else will not open a second front. One whose own footing is unsteady will not gamble on it. One that has defaulted on what it owes cannot find anyone to fund it. And a leader with a great deal to lose personally will refuse, whatever the faction wants.',
      'Allies joining a war are weighed the same way rather than piling in because they were nearby.',
    ],
  },
  {
    id: 'debts-between-powers',
    version: '1.1',
    date: '2026-09-29',
    title: 'Debts between powers come due',
    body: [
      'A faction with money now quietly pays down its oldest obligations, and one that cannot pay defaults — which costs it standing, and sours things with whoever it owed.',
      'That souring is real and it lasts. A creditor who was merely irritated with you last season can be an enemy by the next, and nothing had to happen on a battlefield for it.',
    ],
  },
  {
    id: 'ruin-and-flight-leave-a-mark',
    version: '1.1',
    date: '2026-09-29',
    title: 'Ruin and flight leave a mark',
    body: [
      'A place people have abandoned produces nothing for whoever holds it, and a place that has been wrecked produces less than it did. Holding ground is no longer the same thing as benefiting from it.',
      'People fleeing somewhere now think about where they are going. They avoid land held by people they have reason to fear, and they will walk past a perfectly good destination to do it.',
    ],
  },
  {
    id: 'whispers-are-private',
    version: '1.1',
    date: '2026-09-29',
    title: 'Whispers are private again',
    body: [
      'Live updates — whispers, notifications, everything happening in a campaign as it happens — travelled on channels that were not properly closed. In practice you needed to know a campaign or account identifier to listen in, and those are not secret: a campaign identifier sits in the address bar and gets passed around with every invite link.',
      'Those channels are now closed properly, and the server checks you belong to a campaign before it will send you anything from it. Your whispers go to the person you whispered to.',
      'This changed how your browser connects, so a tab left open across the update needs one refresh before live updates resume. Nothing was lost — anything sent while a tab was stale is still there when it reloads.',
    ],
  },
  {
    id: 'the-story-keeps-its-voice',
    version: '1.1',
    date: '2026-09-29',
    title: 'The story keeps its voice on a bad day',
    body: [
      'When the service that reads your actions had an outage, MythOS used to fall back to its plainest interpretation of what you wrote. Nothing broke, but scenes came out flatter, and there was no way for you to tell that was why.',
      'There is now a second route it can take when the first is unavailable, so a provider having a bad afternoon no longer quietly costs you the quality of an evening.',
      'It is also more patient than it was. When a provider asks it to slow down, MythOS waits and tries again instead of shrugging and writing something plain.',
    ],
  },
  {
    id: 'sessions-stay-yours',
    version: '1.1',
    date: '2026-09-29',
    title: 'Your session stays yours',
    body: [
      'Sign-in used to be held somewhere any script running on the page could read. It now lives somewhere scripts cannot reach at all, and it renews itself quietly in the background so that a long evening of play never drops you back at the login screen mid-scene.',
    ],
  },
  {
    id: 'the-story-tab-goes-somewhere',
    version: '1.1',
    date: '2026-09-29',
    title: 'The Story tab goes somewhere',
    body: [
      'If you opened Story on a phone before making a character, you got a page you could read and a scene you could start but never act in, with nothing on screen explaining why. It was the shortest path into the app and it dead-ended.',
      'It now tells you what is missing and offers to take you to character creation. Reading along without a character is still fine — that was always allowed, it just was not said.',
    ],
  },
  {
    id: 'the-name-of-your-campaign',
    version: '1.1',
    date: '2026-09-29',
    title: 'Your campaign has its name back',
    body: [
      'The header on the story, character and quest pages had been showing a generic word instead of what you called your world. It reads your title again.',
    ],
  },
  {
    id: 'terms-and-privacy',
    version: '1.1',
    date: '2026-09-29',
    title: 'Terms and privacy, in plain words',
    body: [
      'The signup form linked to a terms page and a privacy policy that did not exist. Both are written now, and written against what MythOS actually does rather than from a template: what is stored, who else sees it, how long it is kept, and what happens to your worlds if you leave.',
      'MythOS is in beta and the privacy policy says so, along with the parts that are genuinely uncomfortable — your story text reaches the providers that help generate it, because that is how the thing works.',
    ],
  },
  {
    id: 'nothing-starts-what-it-cannot-finish',
    version: '1.1',
    date: '2026-09-29',
    title: 'Nothing starts work it cannot pay for',
    body: [
      'A scene could begin, and exchanges inside it could run, on an account with nothing left in it — and you would only find out at the end, having already played the scene.',
      'Both now check first. If there is not enough to cover the work, you are told before anything is written rather than after, and told who in the group needs to top up.',
    ],
  },
  {
    id: 'the-recap-waits-for-you',
    version: '1.1',
    date: '2026-09-29',
    title: 'The recap waits until you have read it',
    body: [
      'Your "while you were away" summary marked itself as seen the moment it was generated. If the page failed to load, or you closed the tab before it rendered, that absence was spent — you would never be shown what you missed.',
      'It now waits for the page to actually put it in front of you. If something goes wrong on the way, the same summary is still waiting next time.',
    ],
  },
  {
    id: 'established-characters',
    version: '1.0',
    date: '2026-09-12',
    title: 'Start as someone who has already lived',
    body: [
      'Character creation used to put everyone at the very bottom, whatever you had in mind. If you wanted to play a veteran — someone with a reputation, a rank people recognise, and abilities they earned years before the story opens — you had to start as a nobody and grind the fiction until it agreed with the backstory you had already written.',
      'Now you can claim a standing your world actually recognises, and pick what your character already knows how to do. The world decides what those rungs are called, so a setting that speaks in ranks gives you ranks, and one that has never used the word simply lets you choose what you can already do.',
    ],
  },
  {
    id: 'earned-rank',
    version: '1.0',
    date: '2026-09-12',
    title: 'Rank is something the story gives you',
    body: [
      'Where a world has a ladder, standing on it is now a real part of play rather than a label on your sheet. MythOS moves you when the fiction earns it — when something happens that would actually change how people speak to you — and not for ordinary progress.',
      'It cannot invent a rung. If the ladder your world declared has no such step, nothing is recorded, and you are told why rather than quietly given a title nobody in that world would recognise.',
    ],
  },
  {
    id: 'consequences-that-end',
    version: '1.0',
    date: '2026-09-12',
    title: 'A threat you ended stays ended',
    body: [
      'Resolving something that had been hanging over your character did not always take. The contract was called off in the story, and then went on quietly shaping every scene afterwards as though it never had been. Worse, on a character carrying several, ending one could retire the wrong one.',
      'Both are fixed. What you resolve is what stops, and what you have not resolved keeps its teeth. Threats you have put behind you are also kept rather than deleted — something your character survived is part of who they are, not an absence.',
    ],
  },
  {
    id: 'legible-scenes',
    version: '1.0',
    date: '2026-09-12',
    title: 'Scenes say what they mean',
    body: [
      'Some openings and some entries in the behind-the-screen panel were rendering internal bookkeeping instead of the thing it described. If you ever read a line about a threat and found gibberish where the threat should have been, that was this.',
    ],
  },
  {
    id: 'a-front-door',
    version: '1.0',
    date: '2026-09-12',
    title: 'A front door',
    body: [
      'MythOS has a homepage now — something to send a friend that explains what this is before asking them to sign up, rather than handing them a password field and hoping.',
    ],
  },
]

/** The most recent `count` notes, for the homepage summary. */
export function latestReleaseNotes(count: number): readonly ReleaseNote[] {
  return RELEASE_NOTES.slice(0, Math.max(0, count))
}

/**
 * One update per day, newest first, preserving the order within each. Used by
 * /updates; the homepage shows a flat list instead.
 */
export function releaseNotesByDay(): { version: string; date: string; notes: ReleaseNote[] }[] {
  const days: { version: string; date: string; notes: ReleaseNote[] }[] = []
  for (const note of RELEASE_NOTES) {
    const existing = days.find((d) => d.date === note.date)
    if (existing) existing.notes.push(note)
    else days.push({ version: note.version, date: note.date, notes: [note] })
  }
  return days
}

/** The one line a note is announced with. */
export const gistOf = (note: ReleaseNote): string => note.gist ?? note.body[0].split(/(?<=[.!?])\s/)[0]

/**
 * What somebody has not been shown yet, newest first. An account with no
 * record is shown what came after the day it was made.
 */
export function notesSince(lastSeen: string | null, joined: Date): readonly ReleaseNote[] {
  const at = lastSeen === null ? -1 : RELEASE_NOTES.findIndex((n) => n.id === lastSeen)
  if (at >= 0) return RELEASE_NOTES.slice(0, at)
  const day = joined.toISOString().slice(0, 10)
  return RELEASE_NOTES.filter((n) => n.date > day)
}
