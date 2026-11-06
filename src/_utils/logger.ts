// console, not $debug: custom-source runtimes have no $debug.
export function createLogger(): Console {
  const prefix = `[${__MANIFEST_ID__}]`;
  return {
    log: (...args) => console.log(prefix, ...args),
    info: (...args) => console.info(prefix, ...args),
    warn: (...args) => console.warn(prefix, ...args),
    error: (...args) => console.error(prefix, ...args),
    debug: (...args) => console.debug(prefix, ...args),
  };
}
