import { useContext } from "react";
import { AlbaCtx } from "../context";
import { wallpaperPhoto } from "../wallpapers";

/** The wallpaper: a photo, or the drawn glass shapes. */
export function Wallpaper() {
  const settings = useContext(AlbaCtx)?.settings;
  const photo = wallpaperPhoto(settings);
  if (photo)
    return (
      <div className="wallpaper photo" aria-hidden="true">
        <img src={photo} alt="" draggable={false} />
      </div>
    );
  return (
    <div className="wallpaper" aria-hidden="true">
      <span className="shape shape-1" />
      <span className="shape shape-2" />
      <span className="shape shape-3" />
      <span className="glow" />
      <span className="grain" />
    </div>
  );
}
