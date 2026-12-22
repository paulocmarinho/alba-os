import { createRoot } from "react-dom/client";
import { Alba } from "./Alba";
import { ShellApp } from "./Shell";
import { inShell } from "./bridge";
import { Greeter } from "./components/Greeter";
import { hardenBrowser } from "./hardening";
import "./styles.css";
import "./alba-base.css";
import "./alba.css";

hardenBrowser();
if (inShell) document.documentElement.classList.add("in-shell");
const greeter = new URLSearchParams(location.search).get("greeter") === "1";
if (greeter) document.documentElement.classList.add("in-greeter");
createRoot(document.getElementById("root")!).render(greeter ? <Greeter /> : inShell ? <ShellApp /> : <Alba />);
