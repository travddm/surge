// Runs one script in one Roblox Studio process and hands back what it printed, for
// scripts/record-speed-benchmarks.mjs.
//
// Studio's `RunScript` task opens a place, runs the script in it without simulating Play, writes
// the output to a file, and closes. Studio exits with code 0 even when the script raises, so the
// caller has to read the run's verdict from the output.
//
// The output file starts with a copy of the script's source, and lines of the engine's own can
// come before and after it. A caller must match its sentinels at the start of a line, where no
// line of a script holds one.
import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readSync, readdirSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";

/** Names the folder of the Studio to run, in place of the newest installed one. */
export const STUDIO_VARIABLE = "SURGE_STUDIO_FOLDER";
const EXECUTABLE = "RobloxStudioBeta.exe";

/** How often the output file is read. Studio writes it in blocks of 4096 bytes, and the rest as it closes. */
const POLL_MILLISECONDS = 250;
/**
 * How long Studio may take to create the output file, which it does as it starts the script. One
 * that shows a sign-in or an update prompt instead never does, and would be waited on for good.
 */
const START_SECONDS = 180;
/**
 * How long the output may stay as it is before Studio counts as hung. A suite that prints as it
 * goes is silent for as long as it takes to fill a block. The speed suite's longest such silence
 * over the whole catalog is 77 seconds, computed from the lengths and the rates of the rows in
 * docs/benchmarks/speed-trials.tsv; this is about four times that.
 */
const SILENT_SECONDS = 300;
/**
 * The same limit once the caller has all it waits for. Studio took about six seconds to close
 * after its last write; this is ten times that.
 */
const CLOSE_SECONDS = 60;

/** Raised where the run cannot start or be read; its message is for the terminal as it stands. */
export class StudioError extends Error {}

/**
 * The Studio executable to run: the one in the folder `SURGE_STUDIO_FOLDER` names, or the most
 * recently installed one. Studio is installed in `Roblox Studio`, or in a folder per version under
 * `Roblox/Versions`, named by a hash. A machine can hold both, and an update can leave an older
 * version's folder in place, so the executables' dates decide.
 */
export function findStudio() {
	const folder = process.env[STUDIO_VARIABLE];
	if (folder !== undefined && folder.trim() !== "") {
		const named = resolve(folder, EXECUTABLE);
		if (!existsSync(named))
			throw new StudioError(`${STUDIO_VARIABLE} names a folder with no ${EXECUTABLE}: ${folder}`);
		return named;
	}

	const local = process.env.LOCALAPPDATA ?? "";
	const single = join(local, "Roblox Studio");
	const versions = join(local, "Roblox", "Versions");
	const perVersion = (existsSync(versions) ? readdirSync(versions) : [])
		.filter((name) => name.startsWith("version-"))
		.map((name) => join(versions, name));
	const installed = [single, ...perVersion]
		.map((directory) => join(directory, EXECUTABLE))
		.filter((path) => existsSync(path))
		.sort((left, right) => statSync(right).mtimeMs - statSync(left).mtimeMs);
	if (installed.length === 0) {
		throw new StudioError(
			`No Roblox Studio was found in ${single} or under ${versions}. Install it, or name its folder in ${STUDIO_VARIABLE}.`,
		);
	}
	return installed[0];
}

/**
 * Runs `script` in `place` and passes the output to `onOutput` as text, as it arrives. Resolves
 * with Studio's exit code once Studio has closed and all of the output has been passed on.
 * `output` is where Studio writes, and must end in `.log`. Studio is closed with this process.
 *
 * `onOutput` returns whether the output is complete. A Studio that hangs after that is closed and
 * the run counts as ended, with code 0; one that hangs before it is closed and fails the run.
 */
export function runInStudio({ studio, place, script, output, onOutput }) {
	const outputPath = resolve(output);
	// A file of the run before would be read as this run's.
	try {
		rmSync(outputPath, { force: true });
	} catch (error) {
		throw new StudioError(`${outputPath} cannot be replaced; another run may hold it: ${error.message}`);
	}

	return new Promise((resolvePromise, reject) => {
		const child = spawn(
			studio,
			[
				"--task",
				"RunScript",
				"--localPlaceFile",
				resolve(place),
				"--runScriptFile",
				resolve(script),
				"--outputFile",
				outputPath,
				"--quitAfterExecution",
			],
			// Studio's own streams carry nothing of the script's.
			{ shell: false, stdio: "ignore" },
		);
		// Studio is a windowed program, so the terminal's interrupt reaches this process alone.
		const close = () => child.kill();
		const interrupt = () => process.exit(130);
		process.once("exit", close);
		process.once("SIGINT", interrupt);

		const decoder = new StringDecoder("utf8");
		const block = Buffer.alloc(65536);
		let file;
		let lastChange = Date.now();
		let complete = false;
		/** Why this closed Studio, or `undefined` while it has not. */
		let hung;
		const read = () => {
			if (file === undefined) {
				if (!existsSync(outputPath)) return;
				file = openSync(outputPath, "r");
				lastChange = Date.now();
			}
			let length;
			while ((length = readSync(file, block, 0, block.length, null)) > 0) {
				lastChange = Date.now();
				complete = onOutput(decoder.write(block.subarray(0, length)));
			}
		};

		const poll = setInterval(() => {
			read();
			if (hung !== undefined) return;

			const seconds = file === undefined ? START_SECONDS : complete ? CLOSE_SECONDS : SILENT_SECONDS;
			if (Date.now() - lastChange <= seconds * 1000) return;
			if (file === undefined) {
				hung = `Studio did not start the script within ${seconds} seconds. Open ${studio} by hand: it may be waiting on a sign-in or an update.`;
			} else if (complete) {
				hung = `Studio did not close within ${seconds} seconds of the end of its output, so it was closed.`;
			} else {
				hung = `Studio wrote nothing for ${seconds} seconds and had not finished, so it was closed.`;
			}
			child.kill();
		}, POLL_MILLISECONDS);
		const stop = () => {
			clearInterval(poll);
			process.off("exit", close);
			process.off("SIGINT", interrupt);
		};

		child.on("error", (error) => {
			stop();
			reject(new StudioError(`Failed to run ${studio}: ${error.message}`));
		});
		child.on("close", (code) => {
			stop();
			read();
			if (file !== undefined) closeSync(file);
			if (hung === undefined) {
				resolvePromise(code);
			} else if (complete) {
				console.error(`\n${hung}`);
				resolvePromise(0);
			} else {
				reject(new StudioError(hung));
			}
		});
	});
}
