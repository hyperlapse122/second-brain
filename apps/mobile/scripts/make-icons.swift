// Draws the app icons and splash marks from the web's mark (apps/web/public/icon.svg).
// Run on a Mac from apps/mobile: swift scripts/make-icons.swift
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

func color(_ hex: UInt32, _ alpha: CGFloat = 1) -> CGColor {
  CGColor(srgbRed: CGFloat((hex >> 16) & 0xff) / 255, green: CGFloat((hex >> 8) & 0xff) / 255, blue: CGFloat(hex & 0xff) / 255, alpha: alpha)
}

struct Style {
  var background: UInt32?
  var ink: UInt32
  var tab: UInt32
}

/// `scale` is the mark's 32-unit box as a fraction of the canvas.
func draw(_ name: String, size: Int = 1024, scale: CGFloat, style: Style) {
  let space = CGColorSpace(name: CGColorSpace.sRGB)!
  // An opaque icon has no alpha channel at all, as the App Store asks.
  let alpha: CGImageAlphaInfo = style.background == nil ? .premultipliedLast : .noneSkipLast
  let context = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: alpha.rawValue)!
  if let background = style.background {
    context.setFillColor(color(background))
    context.fill(CGRect(x: 0, y: 0, width: size, height: size))
  }
  let unit = CGFloat(size) * scale / 32
  // The SVG's coordinates: origin at the top left, the box centred.
  context.translateBy(x: (CGFloat(size) - 32 * unit) / 2, y: (CGFloat(size) + 32 * unit) / 2)
  context.scaleBy(x: unit, y: -unit)

  context.setStrokeColor(color(style.ink))
  context.setLineWidth(2)
  context.addPath(CGPath(roundedRect: CGRect(x: 5, y: 4, width: 19, height: 24), cornerWidth: 3.5, cornerHeight: 3.5, transform: nil))
  context.strokePath()

  for (top, alpha) in [(CGFloat(8), CGFloat(1)), (CGFloat(16), CGFloat(0.5))] {
    let path = CGMutablePath()
    path.move(to: CGPoint(x: 24, y: top))
    path.addLine(to: CGPoint(x: 26.5, y: top))
    path.addArc(tangent1End: CGPoint(x: 28, y: top), tangent2End: CGPoint(x: 28, y: top + 1.5), radius: 1.5)
    path.addLine(to: CGPoint(x: 28, y: top + 5))
    path.addLine(to: CGPoint(x: 24, y: top + 5))
    path.closeSubpath()
    context.setFillColor(color(style.tab, alpha))
    context.addPath(path)
    context.fillPath()
  }

  context.setLineCap(.round)
  for (y, end) in [(CGFloat(11), CGFloat(18)), (16, 18), (21, 15)] {
    context.move(to: CGPoint(x: 10, y: y))
    context.addLine(to: CGPoint(x: end, y: y))
  }
  context.strokePath()

  let url = URL(fileURLWithPath: "assets/\(name).png")
  let destination = CGImageDestinationCreateWithURL(url as CFURL, UTType.png.identifier as CFString, 1, nil)!
  CGImageDestinationAddImage(destination, context.makeImage()!, nil)
  guard CGImageDestinationFinalize(destination) else { fatalError("Could not write \(url.path)") }
}

let paper: UInt32 = 0xfaf8f4
let night: UInt32 = 0x2b2824
let violet: UInt32 = 0xb79cf0
let deepViolet: UInt32 = 0x7257bd

// iOS: the system masks the corners. The dark and tinted variants are the mark alone; the system draws behind them.
draw("icon", scale: 0.625, style: Style(background: night, ink: paper, tab: violet))
draw("icon-dark", scale: 0.625, style: Style(background: nil, ink: paper, tab: violet))
draw("icon-tinted", scale: 0.625, style: Style(background: nil, ink: 0xffffff, tab: 0xbdbdbd))
// Android adaptive icon: the mark stays inside the 66dp safe circle of the 108dp layer.
draw("adaptive-foreground", scale: 0.5, style: Style(background: nil, ink: paper, tab: violet))
draw("adaptive-monochrome", scale: 0.5, style: Style(background: nil, ink: 0xffffff, tab: 0xffffff))
draw("splash-light", size: 512, scale: 0.9, style: Style(background: nil, ink: night, tab: deepViolet))
draw("splash-dark", size: 512, scale: 0.9, style: Style(background: nil, ink: paper, tab: violet))
