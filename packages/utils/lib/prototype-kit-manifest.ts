/**
 * What the Fabric prototype kit exposes on `window.FabricKit` (Fizzy #2611),
 * with a short usage hint per export for the generation prompt. The kit itself
 * is built from these same names by `apps/web/scripts/build-prototype-kit.mjs`;
 * a drift test keeps the two lists equal.
 */
export interface PrototypeKitExport {
	name: string;
	hint: string;
}

export const PROTOTYPE_KIT_MANIFEST: readonly PrototypeKitExport[] = [
	{
		name: "cn",
		hint: "cn(...classes): merges class names, later Tailwind classes win",
	},
	{
		name: "Button",
		hint: 'variant: "default" | "primary" | "secondary" | "outline" | "ghost" | "link" | "destructive"; size: "default" | "xs" | "sm" | "lg" | "icon"; onClick',
	},
	{
		name: "Badge",
		hint: 'variant: "default" | "secondary" | "outline" | "info" | "success" | "warning" | "error"',
	},
	{
		name: "Card",
		hint: "container; compose CardHeader > CardTitle + CardDescription, CardContent, CardFooter",
	},
	{ name: "CardHeader", hint: "inside Card" },
	{ name: "CardTitle", hint: "inside CardHeader" },
	{ name: "CardDescription", hint: "inside CardHeader" },
	{ name: "CardContent", hint: "inside Card" },
	{ name: "CardFooter", hint: "inside Card" },
	{
		name: "Input",
		hint: "text input; value, onChange, placeholder, type (never password)",
	},
	{ name: "Textarea", hint: "multi-line input; value, onChange, rows" },
	{ name: "Checkbox", hint: "checked, onCheckedChange(boolean)" },
	{ name: "Switch", hint: "checked, onCheckedChange(boolean)" },
	{
		name: "Select",
		hint: "value, onValueChange; compose SelectTrigger > SelectValue, SelectContent > SelectItem(value)",
	},
	{ name: "SelectTrigger", hint: "inside Select" },
	{ name: "SelectValue", hint: "inside SelectTrigger; placeholder" },
	{ name: "SelectContent", hint: "inside Select" },
	{ name: "SelectItem", hint: "inside SelectContent; value" },
	{ name: "SelectGroup", hint: "inside SelectContent" },
	{ name: "SelectLabel", hint: "inside SelectGroup" },
	{
		name: "Tabs",
		hint: "value/defaultValue, onValueChange; compose TabsList > TabsTrigger(value), TabsContent(value)",
	},
	{ name: "TabsList", hint: "inside Tabs" },
	{ name: "TabsTrigger", hint: "inside TabsList; value" },
	{ name: "TabsContent", hint: "inside Tabs; value" },
	{
		name: "Table",
		hint: "compose TableHeader > TableRow > TableHead, TableBody > TableRow > TableCell",
	},
	{ name: "TableHeader", hint: "inside Table" },
	{ name: "TableBody", hint: "inside Table" },
	{ name: "TableRow", hint: "inside TableHeader or TableBody" },
	{ name: "TableHead", hint: "header cell" },
	{ name: "TableCell", hint: "body cell" },
	{
		name: "Dialog",
		hint: "open, onOpenChange; compose DialogTrigger(asChild), DialogContent > DialogHeader > DialogTitle + DialogDescription, DialogFooter",
	},
	{ name: "DialogTrigger", hint: "inside Dialog; asChild around a Button" },
	{ name: "DialogContent", hint: "inside Dialog" },
	{ name: "DialogHeader", hint: "inside DialogContent" },
	{ name: "DialogFooter", hint: "inside DialogContent" },
	{
		name: "DialogTitle",
		hint: "inside DialogHeader; required for accessibility",
	},
	{ name: "DialogDescription", hint: "inside DialogHeader" },
	{
		name: "DialogClose",
		hint: "inside DialogContent; asChild around a Button",
	},
	{
		name: "DropdownMenu",
		hint: "compose DropdownMenuTrigger(asChild), DropdownMenuContent > DropdownMenuItem(onSelect)",
	},
	{
		name: "DropdownMenuTrigger",
		hint: "inside DropdownMenu; asChild around a Button",
	},
	{ name: "DropdownMenuContent", hint: "inside DropdownMenu" },
	{ name: "DropdownMenuItem", hint: "inside DropdownMenuContent; onSelect" },
	{ name: "DropdownMenuLabel", hint: "inside DropdownMenuContent" },
	{ name: "DropdownMenuSeparator", hint: "inside DropdownMenuContent" },
	{ name: "DropdownMenuGroup", hint: "inside DropdownMenuContent" },
	{ name: "TooltipProvider", hint: "wrap the app once" },
	{
		name: "Tooltip",
		hint: "compose TooltipTrigger(asChild), TooltipContent",
	},
	{ name: "TooltipTrigger", hint: "inside Tooltip" },
	{ name: "TooltipContent", hint: "inside Tooltip" },
	{
		name: "Avatar",
		hint: "compose AvatarImage(src as data: URI only) + AvatarFallback(initials)",
	},
	{ name: "AvatarImage", hint: "inside Avatar" },
	{ name: "AvatarFallback", hint: "inside Avatar" },
	{ name: "Separator", hint: 'orientation: "horizontal" | "vertical"' },
	{ name: "Skeleton", hint: "loading placeholder; className for size" },
];

/**
 * Utility classes the generation prompt offers a prototype. The kit's
 * stylesheet is compiled from its components plus a fixed safelist, so a class
 * outside it renders unstyled; the kit's drift test checks every class here is
 * in the compiled CSS.
 */
export const PROTOTYPE_KIT_UTILITY_CLASSES: readonly string[] = [
	"flex flex-col flex-row flex-wrap flex-1 grid grid-cols-2 grid-cols-3 grid-cols-4 col-span-2 hidden md:flex md:grid md:grid-cols-3",
	"items-center items-start justify-between justify-center gap-2 gap-4 gap-6 space-y-2 space-y-4",
	"p-2 p-4 p-6 px-4 py-2 py-6 m-0 mx-auto mt-2 mt-4 mb-2 mb-4",
	"w-full max-w-md max-w-3xl max-w-6xl min-h-screen h-full",
	"text-xs text-sm text-base text-lg text-xl text-2xl text-3xl font-medium font-semibold font-bold text-center truncate",
	"text-foreground text-muted-foreground text-primary bg-background bg-card bg-muted bg-primary text-primary-foreground",
	"border border-b border-border rounded-md rounded-lg rounded-full shadow-sm divide-y",
	"overflow-auto relative absolute sticky top-0 z-10 cursor-pointer hover:bg-muted transition-colors",
];
