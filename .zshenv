# Antigravity 2.0 runs commands in a non-login, non-interactive zsh (rcs=ON).
# Refresh mise tools and [env] for the current directory; guard on readable global
# config so sandboxed runs without permissions do not unset inherited globals.
if [[ -n "${ANTIGRAVITY_AGENT:-}" && ! -o interactive && -x /opt/homebrew/bin/mise && -r "$HOME/.config/mise/config.toml" ]]; then
  if [[ -z "${HOMEBREW_PREFIX:-}" && -x /opt/homebrew/bin/brew ]]; then
    eval "$(/opt/homebrew/bin/brew shellenv zsh)"
  fi
  eval "$(/opt/homebrew/bin/mise hook-env -s zsh)"
  export MISE_SHELL=zsh

  # Load fnox PM wrappers only when ~/.config/fnox/config.toml is readable (i.e. unsandboxed).
  # Inside Terminal Sandbox, fnox/op cannot access Keychain or network, so local PM commands
  # (e.g. `bun test`) stay unwrapped while unsandboxed registry installs get FLATT_NPM_TOKEN.
  if [[ -r "$HOME/.config/fnox/config.toml" && -r "$HOME/dotfiles/bin/fnox-wrappers.sh" ]]; then
    . "$HOME/dotfiles/bin/fnox-wrappers.sh"
  fi
fi
