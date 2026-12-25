import { useState } from "react";
import "./start-screen.css";

const splashes = [
  "Works on my instance!", "Did you try /reload?", "One more mod won't hurt!",
  "Also check latest.log!", "Only six kinds of copper!", "The pack was small once!",
  "That tag was empty!", "Mind the load order!", "Back up your world!",
  "Now with craftable dirt!", "The scripts have opinions!", "Another optional dependency!",
];

export function StartScreen({ name, version, search, newRecipe, browseMods, switchPack, settings }: {
  name: string; version: string; search: () => void; newRecipe?: () => void;
  browseMods: () => void; switchPack: () => void; settings: () => void;
}) {
  const [splash] = useState(() => splashes[Math.floor(Math.random() * splashes.length)]);
  return <section className="start-screen">
    <div className="start-menu">
      <h1>Lodestone<span aria-hidden="true">{splash}</span></h1>
      <p>{name}{version && ` · ${version}`}</p>
      <button onClick={search}>Search everything</button>
      <button onClick={newRecipe} disabled={!newRecipe} title={newRecipe ? undefined : "Open a pack to add recipes"}>New recipe</button>
      <button onClick={browseMods}>Browse mods</button>
      <div>
        <button onClick={switchPack}>Switch pack</button>
        <button onClick={settings} title="Workspace settings">Settings</button>
      </div>
      <small>Ctrl+K search, Ctrl+B sidebar, Ctrl+J panel</small>
    </div>
  </section>;
}
