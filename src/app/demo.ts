/**
 * The example library content. Written for this program; every person, place and event is invented.
 * It is made with the same operations the author uses, and never touches a book that is already there.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { authorise, writeProse, type AuthorPresence } from "../adapters/vault/authoring.js";
import { newDraft } from "../adapters/vault/drafts.js";
import { makeReadingCopy } from "../adapters/vault/reading.js";
import { saveScene } from "../adapters/vault/structure.js";
import { addSeriesBook, linkCharacter, newSeries, newSeriesCharacter } from "../adapters/vault/universe.js";
import { saveNotes } from "./assist.js";
import * as L from "./library.js";
import * as R from "./records.js";

const P = (...ps: string[]) => ps.join("\n\n");
const STORE = P("The store on Gull Point had sold rope, tinned milk and lamp oil since before Edda Marsh was born, and it still smelled of all three.", "She counted the oil cans twice. Eleven. The book said fourteen.", "\u201cYou\u2019ll wear the numbers off them,\u201d said Joss Pell from the doorway. He had his ferry cap in his hands, and rain on his shoulders.", "\u201cThree gone since Friday.\u201d", "\u201cPeople forget to write things down.\u201d", "Edda turned the page back to Friday. Her own hand, neat as stitching. \u201cI don\u2019t,\u201d she said.");
const LAMP = P("The lighthouse had been dark for nine years. Everybody on the Point agreed on that, the way they agreed on the price of herring.", "So when Edda came round the sea wall and saw a light in the lamp room, she stood quite still and waited for it to turn into something else. The moon in the glass. A gull with the sunset on it.", "It moved from one window to the next, at the height of a hand.", "Behind her, a long way down, the last ferry blew for the crossing. Joss was never early.");
const KEEPER = P("Old Mr. Tolliver kept his brother\u2019s keys in a biscuit tin, and the tin on top of the clock.", "\u201cAll there,\u201d he said, and tipped them on the table. \u201cStore, chapel, boathouse.\u201d", "Edda looked at the three keys and at the four hooks inside the lid.", "\u201cWho dusts up here, Mr. Tolliver?\u201d", "He considered it. \u201cJoss is very good to me,\u201d he said.");

export function createDemo(vault: string, who: AuthorPresence, clock: L.Clock): { book: string; second: string; standalone: string; universe: string } {
  const put = (book: string, title: string, chapter: number, pov: string, day: number, purpose: string, body = "") => { const id = L.createScene(vault, book, { title, chapter, pov, storyDay: day, purpose }, clock); if (body) saveScene(vault, book, id, body, L.scene(vault, book, id).sha, clock); return id; };

  const book = L.createBook(vault, { title: "The Lamp at Gull Point", genre: "mystery", firstChapter: "The Dark Lamp" }, clock);
  const edda = R.addCharacter(vault, book, { name: "Edda Marsh", about: "Keeps the store on Gull Point. Forty-one, exact, slow to accuse anyone.", pronouns: "she/her", voice: "Short sentences. States a fact and lets it stand.", public: "Runs the store and its account book." }, clock);
  const joss = R.addCharacter(vault, book, { name: "Joss Pell", about: "Runs the ferry. Well liked, always slightly late.", pronouns: "he/him", voice: "Easy and teasing. Changes the subject when pressed.", public: "The ferryman." }, clock);
  const toll = R.addCharacter(vault, book, { name: "Mr. Tolliver", about: "Brother of the last lighthouse keeper. Eighty, forgetful about days but not about people.", public: "Lives by the chapel." }, clock);
  const s1 = put(book, "Three cans short", 1, edda, 1, "Edda finds that lamp oil is missing", STORE);
  const s2 = put(book, "A light where there is none", 1, edda, 1, "Edda sees somebody in the dark lighthouse", LAMP);
  const s3 = put(book, "Four hooks", 1, edda, 2, "Edda learns that the lighthouse key is gone, and who could have taken it", KEEPER);
  const s4 = put(book, "What Joss carries over", 1, edda, 3, "Edda asks Joss directly, and he nearly tells her");
  R.addTrait(vault, book, edda, { field: "history", text: "Her father lost his boat on the night the lighthouse failed." }, clock);
  R.addRelationship(vault, book, { a: edda, b: joss, dimension: "trust", view: edda, text: "Edda trusts Joss as she trusts the tide table: he is late, but he comes.", scene: s1 }, clock);
  R.addRelationship(vault, book, { a: edda, b: joss, dimension: "trust", view: edda, text: "Edda begins to count what Joss does not say.", scene: s3 }, clock);
  R.addWorld(vault, book, { name: "The lighthouse", kind: "location", about: "Dark for nine years. The door is locked and the key was the keeper\u2019s.", scene: s1 }, clock);
  R.addWorld(vault, book, { name: "The ferry", kind: "travel", about: "Two crossings a day. The last one leaves at dusk.", scene: s1 }, clock);
  R.addFact(vault, book, { subject: joss, key: "what he does at night", value: "Joss lights the lamp to guide in a boat with refugees aboard", scene: s1, secret: true, words: "I light the lamp", knownBy: [joss] }, who, clock);
  R.addKnowledge(vault, book, { who: toll, state: "suspects", text: "that Joss borrowed the lighthouse key", scene: s3, channel: "inferred" }, clock);
  R.addEvent(vault, book, { day: -3285, text: "The lighthouse goes dark in a storm, and two boats are lost." }, who, clock);
  R.addPlan(vault, book, { type: "development", topic: "premise", text: "In a place where everyone knows everyone, somebody is lighting a lamp that has been dark for nine years, for a good reason." }, clock);
  R.addPlan(vault, book, { type: "development", topic: "ending", text: "Does Edda write the missing oil into the book, or not?", open: true }, clock);
  R.addPlan(vault, book, { type: "setup", text: "Edda never forgets to write a sale down.", scene: s1, payoff: s4 }, clock);
  R.addPlan(vault, book, { type: "card", scene: s4, entry: "The ferry is tied up and Joss is alone on it.", exit: "Joss has told her nothing, and she knows that she is right.", words: 700, text: "Slow. Edda speaks first and last. Joss does not explain the lamp." }, clock);
  // A change to one paragraph only, made the way an accepted answer is. It uses up its instruction.
  { const at = L.scene(vault, book, s1), scope = authorise(vault, book, { scenes: [s1], mode: "directed", instruction: "Rewrite only the fifth paragraph. Joss should sound easier than he feels.", paragraphs: [5, 5], recordedBy: "author-app", expectVersion: at.hash, clock })[0]!; const ps = at.body.split("\n\n"); ps[4] = "\u201cPeople forget to write things down,\u201d he said, and looked at the rain as if it had asked him something."; writeProse(vault, book, scope.id, s1, ps.join("\n\n"), "example text", { clock }); }
  // Two suggestions that wait for a decision. The second one contradicts the first scene, on purpose.
  R.fileSuggestion(vault, book, { kind: "world", fields: { name: "The chapel bell", about: "It is rung for a boat overdue, never for services." }, complete: true }, s3, clock);
  R.fileSuggestion(vault, book, { kind: "world", fields: { name: "The lighthouse", about: "Dark for twelve years." }, complete: true }, s3, clock);

  const second = L.createBook(vault, { title: "Low Water", genre: "mystery", firstChapter: "Low Water" }, clock);
  const edda2 = R.addCharacter(vault, second, { name: "Edda Marsh", about: "Still keeps the store. The lamp has been lit openly for a year.", voice: "Short sentences. Asks more than she used to." }, clock);
  put(second, "A stranger buys rope", 1, edda2, 1, "Someone new comes to the Point", P("\u201cHow much rope?\u201d said Edda.", "The stranger thought about it for longer than rope deserved.", "\u201cHow deep is the harbour?\u201d"));

  const universe = `${L.freshId("The Gull Coast", "universe", (x) => fs.existsSync(path.join(vault, "series", x)))}`;
  newSeries(vault, universe, "The Gull Coast", clock);
  addSeriesBook(vault, universe, book, null, clock);
  addSeriesBook(vault, universe, second, book, clock);
  const shared = "ch-edda-marsh";
  newSeriesCharacter(vault, universe, shared, "Edda Marsh", clock);
  linkCharacter(vault, universe, shared, book, edda, R.byAuthor(vault), clock);
  linkCharacter(vault, universe, shared, second, edda2, R.byAuthor(vault), clock);
  R.addShared(vault, universe, { file: "character", who: shared, row: { aspect: "history", text: "Born on the Point, over the store." } }, clock);
  R.addShared(vault, universe, { file: "truths", row: { about: "The Point", text: "One road, one store, one chapel, and a ferry twice a day." } }, clock);

  const standalone = L.createBook(vault, { title: "The Unmapped Room", genre: "fantasy", firstChapter: "The Survey" }, clock);
  const wen = R.addCharacter(vault, standalone, { name: "Wen Abara", about: "Apprentice surveyor in a palace that adds rooms to itself.", pronouns: "they/them" }, clock);
  put(standalone, "Forty paces", 1, wen, 1, "Wen measures the same corridor twice", P("The corridor had been thirty-eight paces long on Tuesday.", "Wen walked it again, heel to toe, and wrote *forty* in the margin. Then they went back to find out where the other two had come from."));
  put(standalone, "The door behind the ruler", 1, wen, 1, "Wen finds the room");

  saveNotes(vault, book, s2, "review", [
    { kind: "works", paragraph: 3, quote: "at the height of a hand", text: "The light is given a height before it is given a person. The reader works out that somebody is carrying it." },
    { kind: "problem", paragraph: 1, quote: "the way they agreed on the price of herring", text: "This is the second dry comparison about the Point in two scenes. One of them could go, so that the other lands." },
  ], clock);
  newDraft(vault, book, { name: "Second draft", lineage: "continues", src: R.byAuthor(vault), clock });
  { const at = L.scene(vault, book, s2); saveScene(vault, book, s2, at.body.replace("Joss was never early.", "Joss was never early. Tonight he was."), at.sha, clock, { alwaysKeep: true }); }
  makeReadingCopy(vault, book, clock);
  return { book, second, standalone, universe };
}
