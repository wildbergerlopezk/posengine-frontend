"use client"

import * as React from "react"
import {
  ArrowDown as IconoirArrowDown,
  ArrowDownCircle as IconoirArrowDownCircle,
  ArrowDownLeft as IconoirArrowDownLeft,
  ArrowLeft as IconoirArrowLeft,
  ArrowRight as IconoirArrowRight,
  ArrowSeparate as IconoirArrowSeparate,
  ArrowUp as IconoirArrowUp,
  ArrowUpCircle as IconoirArrowUpCircle,
  ArrowUpRight as IconoirArrowUpRight,
  Bed as IconoirBed,
  Bell as IconoirBell,
  BookStack as IconoirBookStack,
  BoxIso as IconoirBoxIso,
  Building as IconoirBuilding,
  Calculator as IconoirCalculator,
  Calendar as IconoirCalendar,
  Car as IconoirCar,
  Cart as IconoirCart,
  Cash as IconoirCash,
  Check as IconoirCheck,
  CheckCircle as IconoirCheckCircle,
  Circle as IconoirCircle,
  Clock as IconoirClock,
  ClockRotateRight as IconoirClockRotateRight,
  CloudUpload as IconoirCloudUpload,
  CodeBracketsSquare as IconoirCodeBracketsSquare,
  CoffeeCup as IconoirCoffeeCup,
  Coins as IconoirCoins,
  Computer as IconoirComputer,
  CreditCard as IconoirCreditCard,
  Cutlery as IconoirCutlery,
  DeliveryTruck as IconoirDeliveryTruck,
  Dollar as IconoirDollar,
  Download as IconoirDownload,
  Drag as IconoirDrag,
  EditPencil as IconoirEditPencil,
  Eye as IconoirEye,
  EyeClosed as IconoirEyeClosed,
  FastArrowLeft as IconoirFastArrowLeft,
  FastArrowRight as IconoirFastArrowRight,
  FilterList as IconoirFilterList,
  Folder as IconoirFolder,
  FolderPlus as IconoirFolderPlus,
  Garage as IconoirGarage,
  GlassHalf as IconoirGlassHalf,
  Globe as IconoirGlobe,
  GraphDown as IconoirGraphDown,
  GraphUp as IconoirGraphUp,
  Group as IconoirGroup,
  Gym as IconoirGym,
  HalfMoon as IconoirHalfMoon,
  Hammer as IconoirHammer,
  Hashtag as IconoirHashtag,
  Heart as IconoirHeart,
  HelpCircle as IconoirHelpCircle,
  Home as IconoirHome,
  HospitalCircle as IconoirHospitalCircle,
  InfoCircle as IconoirInfoCircle,
  KeyCommand as IconoirKeyCommand,
  Label as IconoirLabel,
  List as IconoirList,
  Lock as IconoirLock,
  LockSlash as IconoirLockSlash,
  LogOut as IconoirLogOut,
  Mail as IconoirMail,
  MapPin as IconoirMapPin,
  Menu as IconoirMenu,
  Minus as IconoirMinus,
  MoreHoriz as IconoirMoreHoriz,
  MoreVert as IconoirMoreVert,
  NavArrowDown as IconoirNavArrowDown,
  NavArrowLeft as IconoirNavArrowLeft,
  NavArrowRight as IconoirNavArrowRight,
  NavArrowUp as IconoirNavArrowUp,
  Notes as IconoirNotes,
  OpenBook as IconoirOpenBook,
  Package as IconoirPackage,
  Packages as IconoirPackages,
  Page as IconoirPage,
  PasteClipboard as IconoirPasteClipboard,
  Percentage as IconoirPercentage,
  PharmacyCrossCircle as IconoirPharmacyCrossCircle,
  Phone as IconoirPhone,
  Plus as IconoirPlus,
  PlusCircle as IconoirPlusCircle,
  Printer as IconoirPrinter,
  Prohibition as IconoirProhibition,
  Refresh as IconoirRefresh,
  Reports as IconoirReports,
  Safe as IconoirSafe,
  Scissor as IconoirScissor,
  Search as IconoirSearch,
  Settings as IconoirSettings,
  ShoppingBag as IconoirShoppingBag,
  SidebarCollapse as IconoirSidebarCollapse,
  Sparks as IconoirSparks,
  SunLight as IconoirSunLight,
  SystemRestart as IconoirSystemRestart,
  Tools as IconoirTools,
  Trash as IconoirTrash,
  Undo as IconoirUndo,
  Upload as IconoirUpload,
  User as IconoirUser,
  UserPlus as IconoirUserPlus,
  ViewGrid as IconoirViewGrid,
  ViewStructureDown as IconoirViewStructureDown,
  Wallet as IconoirWallet,
  WarningCircle as IconoirWarningCircle,
  WarningTriangle as IconoirWarningTriangle,
  WeightAlt as IconoirWeightAlt,
  WifiOff as IconoirWifiOff,
  Wrench as IconoirWrench,
  Xmark as IconoirXmark,
  XmarkCircle as IconoirXmarkCircle,
} from "iconoir-react"

export interface AppIconProps extends Omit<React.SVGProps<SVGSVGElement>, "ref"> {
  size?: number | string
}

export type AppIcon = React.ForwardRefExoticComponent<
  AppIconProps & React.RefAttributes<SVGSVGElement>
>

type IconoirComponent = React.ForwardRefExoticComponent<
  Omit<React.SVGProps<SVGSVGElement>, "ref"> & React.RefAttributes<SVGSVGElement>
>

function createIcon(Component: IconoirComponent, displayName: string): AppIcon {
  const Wrapped = React.forwardRef<SVGSVGElement, AppIconProps>(
    ({ size, width, height, strokeWidth, ...rest }, ref) => (
      <Component
        ref={ref}
        width={width ?? size ?? 24}
        height={height ?? size ?? 24}
        strokeWidth={strokeWidth ?? 1.5}
        {...rest}
      />
    ),
  )
  Wrapped.displayName = displayName
  return Wrapped
}

export const AlertCircle = createIcon(IconoirWarningCircle, "AlertCircle")
export const AlertTriangle = createIcon(IconoirWarningTriangle, "AlertTriangle")
export const ArrowDown = createIcon(IconoirArrowDown, "ArrowDown")
export const ArrowDownCircle = createIcon(IconoirArrowDownCircle, "ArrowDownCircle")
export const ArrowDownLeft = createIcon(IconoirArrowDownLeft, "ArrowDownLeft")
export const ArrowLeft = createIcon(IconoirArrowLeft, "ArrowLeft")
export const ArrowLeftRight = createIcon(IconoirArrowSeparate, "ArrowLeftRight")
export const ArrowRight = createIcon(IconoirArrowRight, "ArrowRight")
export const ArrowUp = createIcon(IconoirArrowUp, "ArrowUp")
export const ArrowUpCircle = createIcon(IconoirArrowUpCircle, "ArrowUpCircle")
export const ArrowUpRight = createIcon(IconoirArrowUpRight, "ArrowUpRight")
export const Ban = createIcon(IconoirProhibition, "Ban")
export const Banknote = createIcon(IconoirCash, "Banknote")
export const BarChart3 = createIcon(IconoirReports, "BarChart3")
export const BedDouble = createIcon(IconoirBed, "BedDouble")
export const Bell = createIcon(IconoirBell, "Bell")
export const BookOpen = createIcon(IconoirOpenBook, "BookOpen")
export const Boxes = createIcon(IconoirPackages, "Boxes")
export const Building2 = createIcon(IconoirBuilding, "Building2")
export const Calculator = createIcon(IconoirCalculator, "Calculator")
export const Calendar = createIcon(IconoirCalendar, "Calendar")
export const CalendarDays = createIcon(IconoirCalendar, "CalendarDays")
export const Car = createIcon(IconoirCar, "Car")
export const Check = createIcon(IconoirCheck, "Check")
export const CheckCircle = createIcon(IconoirCheckCircle, "CheckCircle")
export const CheckCircle2 = createIcon(IconoirCheckCircle, "CheckCircle2")
export const ChevronDown = createIcon(IconoirNavArrowDown, "ChevronDown")
export const ChevronLeft = createIcon(IconoirNavArrowLeft, "ChevronLeft")
export const ChevronRight = createIcon(IconoirNavArrowRight, "ChevronRight")
export const ChevronUp = createIcon(IconoirNavArrowUp, "ChevronUp")
export const ChevronsLeft = createIcon(IconoirFastArrowLeft, "ChevronsLeft")
export const ChevronsRight = createIcon(IconoirFastArrowRight, "ChevronsRight")
export const CircleIcon = createIcon(IconoirCircle, "CircleIcon")
export const ClipboardList = createIcon(IconoirPasteClipboard, "ClipboardList")
export const Clock = createIcon(IconoirClock, "Clock")
export const Clock3 = createIcon(IconoirClock, "Clock3")
export const Coffee = createIcon(IconoirCoffeeCup, "Coffee")
export const Coins = createIcon(IconoirCoins, "Coins")
export const Construction = createIcon(IconoirTools, "Construction")
export const CreditCard = createIcon(IconoirCreditCard, "CreditCard")
export const Dog = createIcon(IconoirHeart, "Dog")
export const DollarSign = createIcon(IconoirDollar, "DollarSign")
export const Download = createIcon(IconoirDownload, "Download")
export const Dumbbell = createIcon(IconoirGym, "Dumbbell")
export const Eye = createIcon(IconoirEye, "Eye")
export const EyeOff = createIcon(IconoirEyeClosed, "EyeOff")
export const FileCode = createIcon(IconoirCodeBracketsSquare, "FileCode")
export const FileText = createIcon(IconoirPage, "FileText")
export const Folder = createIcon(IconoirFolder, "Folder")
export const FolderOpen = createIcon(IconoirFolderPlus, "FolderOpen")
export const FolderTree = createIcon(IconoirViewStructureDown, "FolderTree")
export const Globe = createIcon(IconoirGlobe, "Globe")
export const GripVerticalIcon = createIcon(IconoirDrag, "GripVerticalIcon")
export const HardHat = createIcon(IconoirHammer, "HardHat")
export const Hash = createIcon(IconoirHashtag, "Hash")
export const HelpCircle = createIcon(IconoirHelpCircle, "HelpCircle")
export const History = createIcon(IconoirClockRotateRight, "History")
export const Home = createIcon(IconoirHome, "Home")
export const Info = createIcon(IconoirInfoCircle, "Info")
export const Keyboard = createIcon(IconoirKeyCommand, "Keyboard")
export const Layers = createIcon(IconoirBookStack, "Layers")
export const LayoutDashboard = createIcon(IconoirViewGrid, "LayoutDashboard")
export const List = createIcon(IconoirList, "List")
export const ListFilter = createIcon(IconoirFilterList, "ListFilter")
export const Loader2 = createIcon(IconoirSystemRestart, "Loader2")
export const Lock = createIcon(IconoirLock, "Lock")
export const LockKeyhole = createIcon(IconoirLock, "LockKeyhole")
export const LogOut = createIcon(IconoirLogOut, "LogOut")
export const Mail = createIcon(IconoirMail, "Mail")
export const MapPin = createIcon(IconoirMapPin, "MapPin")
export const Menu = createIcon(IconoirMenu, "Menu")
export const Minus = createIcon(IconoirMinus, "Minus")
export const Monitor = createIcon(IconoirComputer, "Monitor")
export const Moon = createIcon(IconoirHalfMoon, "Moon")
export const MoreHorizontal = createIcon(IconoirMoreHoriz, "MoreHorizontal")
export const MoreVertical = createIcon(IconoirMoreVert, "MoreVertical")
export const Package = createIcon(IconoirPackage, "Package")
export const PackagePlus = createIcon(IconoirBoxIso, "PackagePlus")
export const PanelLeftIcon = createIcon(IconoirSidebarCollapse, "PanelLeftIcon")
export const Pencil = createIcon(IconoirEditPencil, "Pencil")
export const Percent = createIcon(IconoirPercentage, "Percent")
export const Phone = createIcon(IconoirPhone, "Phone")
export const Pill = createIcon(IconoirPharmacyCrossCircle, "Pill")
export const Plus = createIcon(IconoirPlus, "Plus")
export const PlusCircle = createIcon(IconoirPlusCircle, "PlusCircle")
export const Printer = createIcon(IconoirPrinter, "Printer")
export const Receipt = createIcon(IconoirNotes, "Receipt")
export const RefreshCw = createIcon(IconoirRefresh, "RefreshCw")
export const RotateCcw = createIcon(IconoirUndo, "RotateCcw")
export const Scale = createIcon(IconoirWeightAlt, "Scale")
export const Scissors = createIcon(IconoirScissor, "Scissors")
export const Search = createIcon(IconoirSearch, "Search")
export const Settings = createIcon(IconoirSettings, "Settings")
export const ShoppingBag = createIcon(IconoirShoppingBag, "ShoppingBag")
export const ShoppingCart = createIcon(IconoirCart, "ShoppingCart")
export const Sparkles = createIcon(IconoirSparks, "Sparkles")
export const Stethoscope = createIcon(IconoirHospitalCircle, "Stethoscope")
export const Sun = createIcon(IconoirSunLight, "Sun")
export const Tag = createIcon(IconoirLabel, "Tag")
export const Tags = createIcon(IconoirLabel, "Tags")
export const Trash2 = createIcon(IconoirTrash, "Trash2")
export const TrendingDown = createIcon(IconoirGraphDown, "TrendingDown")
export const TrendingUp = createIcon(IconoirGraphUp, "TrendingUp")
export const TriangleAlert = createIcon(IconoirWarningTriangle, "TriangleAlert")
export const Truck = createIcon(IconoirDeliveryTruck, "Truck")
export const Unlock = createIcon(IconoirLockSlash, "Unlock")
export const Upload = createIcon(IconoirUpload, "Upload")
export const UploadCloud = createIcon(IconoirCloudUpload, "UploadCloud")
export const User = createIcon(IconoirUser, "User")
export const UserPlus = createIcon(IconoirUserPlus, "UserPlus")
export const Users = createIcon(IconoirGroup, "Users")
export const UtensilsCrossed = createIcon(IconoirCutlery, "UtensilsCrossed")
export const Vault = createIcon(IconoirSafe, "Vault")
export const Wallet = createIcon(IconoirWallet, "Wallet")
export const Warehouse = createIcon(IconoirGarage, "Warehouse")
export const WifiOff = createIcon(IconoirWifiOff, "WifiOff")
export const Wine = createIcon(IconoirGlassHalf, "Wine")
export const Wrench = createIcon(IconoirWrench, "Wrench")
export const X = createIcon(IconoirXmark, "X")
export const XCircle = createIcon(IconoirXmarkCircle, "XCircle")

// Shadcn *Icon aliases
export const CheckIcon = Check
export const ChevronDownIcon = ChevronDown
export const ChevronLeftIcon = ChevronLeft
export const ChevronRightIcon = ChevronRight
export const ChevronUpIcon = ChevronUp
export const Loader2Icon = Loader2
export const MinusIcon = Minus
export const MoreHorizontalIcon = MoreHorizontal
export const SearchIcon = Search
export const XIcon = X
