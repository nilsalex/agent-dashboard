{
  description = "playwright env";
  nixConfig.bash-prompt-prefix = "[nix(playwright)] ";
  inputs = {
    nixpkgs.url = "github:nixos/nixpkgs/nixos-unstable";
    nixpkgs-23-05.url = "github:NixOS/nixpkgs/nixos-23.05";
    nixpkgs-24-05.url = "github:NixOS/nixpkgs/nixos-24.05";
  };

  outputs =
    {
      self,
      nixpkgs,
      nixpkgs-23-05,
      nixpkgs-24-05,
    }:
    let
      pkgs = nixpkgs.legacyPackages.x86_64-linux.pkgs;
      pkgs-23-05 = nixpkgs-23-05.legacyPackages.x86_64-linux.pkgs;
      pkgs-24-05 = nixpkgs-24-05.legacyPackages.x86_64-linux.pkgs;
    in
    {
      devShells.x86_64-linux.default = pkgs.mkShell {
        name = "playwright env";
        packages = with pkgs; [
          nodejs_24
          pnpm
          kind
          kubectl
          # cloud-provider-kind runs as a Docker container (registry.k8s.io/cloud-provider-kind/cloud-controller-manager)
          # not as a host binary — no package needed here
        ];

        # provide required libraries for playwright
        # (this list might change depending on the version)
        NIX_LD_LIBRARY_PATH = pkgs.lib.makeLibraryPath [
          pkgs.glib-networking
          pkgs.libnghttp2
          pkgs.libpsl
          pkgs.libdrm
          pkgs.libmanette
          pkgs.wayland
          pkgs.hyphen
          pkgs.libtasn1
          pkgs.libsecret
          pkgs.enchant
          pkgs.fontconfig
          pkgs.freetype
          pkgs.libpng
          pkgs.libjpeg8
          pkgs.libepoxy
          pkgs.libavif
          pkgs.libwebp
          pkgs.flite
          pkgs.libgpg-error
          pkgs.libgpg-error
          pkgs.libgcrypt
          pkgs.libopus
          pkgs.libevent
          pkgs-24-05.libvpx
          pkgs.woff2
          pkgs.lcms
          pkgs.libxslt
          pkgs.sqlite
          pkgs-23-05.libxml2
          pkgs.zlib
          pkgs.xz
          pkgs.libgcc.lib
          pkgs.icu74
          pkgs.graphene
          pkgs.vulkan-loader
          pkgs.gdk-pixbuf
          pkgs.harfbuzzFull
          pkgs.harfbuzz
          pkgs.gtk3
          pkgs.gtk4
          pkgs.gst_all_1.gst-plugins-base
          pkgs.gst_all_1.gst-plugins-good
          pkgs.gst_all_1.gst-plugins-bad
          pkgs.gst_all_1.gst-plugins-ugly
          pkgs.gst_all_1.gstreamer
          pkgs.pango
          pkgs.cairo
          pkgs.cups
          pkgs.glib
          pkgs.nspr
          pkgs.nss
          pkgs.dbus
          pkgs.at-spi2-atk
          pkgs.expat
          pkgs.libX11
          pkgs.libXcomposite
          pkgs.libXdamage
          pkgs.libXext
          pkgs.libXfixes
          pkgs.libXrandr
          pkgs.libxcb
          pkgs.libxkbcommon
          pkgs.libgbm
          pkgs.systemd
          pkgs.alsa-lib
        ];
        # tells nix-ld which loader to use
        NIX_LD = pkgs.lib.fileContents "${pkgs.stdenv.cc}/nix-support/dynamic-linker";

        # tell playwright not to check for system requirements
        PLAYWRIGHT_SKIP_VALIDATE_HOST_REQUIREMENTS = "true";

        GIO_MODULE_DIR = "${pkgs.glib-networking}/lib/gio/modules";

        # tell playwright where to store the browser binaries. I like to keep them in the project directory
        shellHook = ''
          export PLAYWRIGHT_BROWSERS_PATH="$PWD/.playwright";
        '';
      };
    };
}
