# Antigravity 2.0 runs commands in a non-login, non-interactive zsh (rcs=ON).
# Refresh mise tools and [env] for the current directory; guard on readable global
# config so sandboxed runs without permissions do not unset inherited globals.
if [[ -n "${ANTIGRAVITY_AGENT:-}" && ! -o interactive && -x /opt/homebrew/bin/mise && -r "$HOME/.config/mise/config.toml" ]]; then
  if [[ -z "${HOMEBREW_PREFIX:-}" && -x /opt/homebrew/bin/brew ]]; then
    eval "$(/opt/homebrew/bin/brew shellenv zsh)"
  fi
  eval "$(/opt/homebrew/bin/mise hook-env -s zsh)"
  export MISE_SHELL=zsh
fi
